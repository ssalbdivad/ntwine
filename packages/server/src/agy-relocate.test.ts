import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import Database from "./sqlite.ts"
import {
  installAgyConversationDb,
  relocateAgyConversationDb,
  rewriteProtobufStrings,
  snapshotSqliteFile,
  verifySqliteIntegrity,
} from "./agy-relocate.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "ntwine-agy-reloc-")))
after(() => rmSync(root, { recursive: true, force: true }))

function varint(n: number): Buffer {
  const out: number[] = []
  let v = n
  do {
    let b = v & 0x7f
    v >>>= 7
    if (v > 0) b |= 0x80
    out.push(b)
  } while (v > 0)
  return Buffer.from(out)
}

function ldField(fieldNumber: number, payload: Buffer): Buffer {
  return Buffer.concat([varint((fieldNumber << 3) | 2), varint(payload.length), payload])
}

function varintField(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([varint((fieldNumber << 3) | 0), varint(value)])
}

function fixed64Field(fieldNumber: number, bytes: Buffer): Buffer {
  return Buffer.concat([varint((fieldNumber << 3) | 1), bytes])
}

describe("protobuf wire-format string rewriting", () => {
  it("rewrites nested strings across length-varint boundaries while leaving other wire types intact", () => {
    const shortUri = "file:///a/repo"
    // Longer than 127 bytes so the enclosing message's length varint grows from 1 byte to 2 bytes.
    const longUri = `file:///${"segment/".repeat(18)}repo`
    const opaque = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xde, 0xad, 0xbe, 0xef])
    const inner = Buffer.concat([
      ldField(1, Buffer.from(shortUri, "utf8")),
      varintField(2, 42),
      ldField(3, Buffer.from("untouched", "utf8")),
    ])
    const outer = Buffer.concat([
      ldField(1, inner),
      fixed64Field(2, opaque),
      ldField(4, opaque), // non-UTF8 binary payload must stay byte-for-byte identical
    ])

    const grown = rewriteProtobufStrings(outer, (s) => (s === shortUri ? longUri : undefined))
    assert.ok(grown?.changed)
    const expectedInner = Buffer.concat([
      ldField(1, Buffer.from(longUri, "utf8")),
      varintField(2, 42),
      ldField(3, Buffer.from("untouched", "utf8")),
    ])
    const expectedOuter = Buffer.concat([
      ldField(1, expectedInner),
      fixed64Field(2, opaque),
      ldField(4, opaque),
    ])
    assert.deepEqual(grown.data, expectedOuter)

    // Round-trip back to the shorter string restores the exact original bytes.
    const shrunk = rewriteProtobufStrings(grown.data, (s) => (s === longUri ? shortUri : undefined))
    assert.ok(shrunk?.changed)
    assert.deepEqual(shrunk.data, outer)
  })

  it("returns undefined for truncated or non-protobuf blobs without throwing", () => {
    assert.equal(rewriteProtobufStrings(Buffer.from([0x0a, 0x20, 0x41]), () => "x"), undefined)
    assert.equal(rewriteProtobufStrings(Buffer.from([0x00]), () => "x"), undefined)
    assert.equal(rewriteProtobufStrings(Buffer.from([0x0b]), () => "x"), undefined) // wire type 3 (group)
  })
})

describe("relocating an Antigravity conversation database", () => {
  it("rewrites workspace URIs in metadata tables and leaves steps and gen_metadata byte-for-byte intact", () => {
    const dbPath = join(root, "conv.db")
    const db = new Database(dbPath)
    db.exec(`
      CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE executor_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `)
    const meta = ldField(1, ldField(1, Buffer.from("file:///Users/ssalb/ntwine", "utf8")))
    const exec = Buffer.concat([
      ldField(12, Buffer.from("file:///Users/ssalb/ntwine", "utf8")),
      ldField(12, Buffer.from("file:///Users/ssalb/.gemini/antigravity-cli", "utf8")),
    ])
    const stepBlob = ldField(1, Buffer.from("file:///Users/ssalb/ntwine", "utf8"))
    const genBlob = ldField(1, Buffer.from("signed-thought:/Users/ssalb/ntwine", "utf8"))
    db.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(meta)
    db.prepare("INSERT INTO executor_metadata (idx, data) VALUES (0, ?)").run(exec)
    db.prepare("INSERT INTO steps (idx, step_payload) VALUES (0, ?)").run(stepBlob)
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (0, ?)").run(genBlob)
    db.close()

    relocateAgyConversationDb(dbPath, [
      { from: "/Users/ssalb/ntwine", to: "/home/ssalb/code/ntwine" },
      { from: "/Users/ssalb", to: "/home/ssalb" },
    ])

    const check = new Database(dbPath, { readonly: true })
    try {
      const gotMeta = Buffer.from((check.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get() as { data: Uint8Array }).data)
      const gotExec = Buffer.from((check.prepare("SELECT data FROM executor_metadata WHERE idx = 0").get() as { data: Uint8Array }).data)
      const gotStep = Buffer.from((check.prepare("SELECT step_payload FROM steps WHERE idx = 0").get() as { step_payload: Uint8Array }).step_payload)
      const gotGen = Buffer.from((check.prepare("SELECT data FROM gen_metadata WHERE idx = 0").get() as { data: Uint8Array }).data)
      assert.deepEqual(gotMeta, ldField(1, ldField(1, Buffer.from("file:///home/ssalb/code/ntwine", "utf8"))))
      assert.deepEqual(gotExec, Buffer.concat([
        ldField(12, Buffer.from("file:///home/ssalb/code/ntwine", "utf8")),
        ldField(12, Buffer.from("file:///home/ssalb/.gemini/antigravity-cli", "utf8")),
      ]))
      assert.deepEqual(gotStep, stepBlob, "steps stay byte-for-byte untouched")
      assert.deepEqual(gotGen, genBlob, "gen_metadata stays byte-for-byte untouched")
    } finally {
      check.close()
    }
  })

  it("snapshots a WAL-mode database into one self-contained DELETE-mode file without touching origin mtimes", () => {
    const dbPath = join(root, "wal.db")
    const writer = new Database(dbPath)
    writer.pragma("journal_mode = WAL")
    writer.pragma("wal_autocheckpoint = 0")
    writer.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT)")
    writer.prepare("INSERT INTO kv (k, v) VALUES ('code', 'FALCON-7')").run()
    assert.equal(existsSync(`${dbPath}-wal`), true)

    const beforeDb = statSync(dbPath)
    const beforeWal = statSync(`${dbPath}-wal`)
    const bytes = snapshotSqliteFile(dbPath)
    const afterDb = statSync(dbPath)
    const afterWal = statSync(`${dbPath}-wal`)
    writer.close()

    assert.equal(afterDb.mtimeMs, beforeDb.mtimeMs)
    assert.equal(afterWal.mtimeMs, beforeWal.mtimeMs)
    assert.equal(afterWal.size, beforeWal.size)

    const restored = join(root, "restored.db")
    writeFileSync(restored, bytes)
    verifySqliteIntegrity(restored)
    const reader = new Database(restored, { readonly: true })
    try {
      const row = reader.prepare("SELECT v FROM kv WHERE k = 'code'").get() as { v: string } | undefined
      assert.equal(row?.v, "FALCON-7")
      const mode = reader.pragma("journal_mode") as Array<{ journal_mode: string }>
      assert.equal(mode[0]?.journal_mode.toLowerCase(), "delete")
    } finally {
      reader.close()
    }
  })

  it("refuses to snapshot a corrupt SQLite database", () => {
    const badPath = join(root, "corrupt-src.db")
    writeFileSync(badPath, Buffer.from("SQLite format 3\0" + "X".repeat(8192)))
    assert.throws(() => snapshotSqliteFile(badPath), /malformed|not a database|integrity/i)
  })

  it("installs valid conversation DBs atomically and rejects corrupt incoming DBs without touching existing files", () => {
    const installDir = join(root, "install-check")
    const destPath = join(installDir, "conv.db")

    // Seed a healthy existing DB on disk plus stale sidecars.
    const seedPath = join(root, "seed.db")
    const seed = new Database(seedPath)
    seed.exec("CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);")
    seed.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(
      ldField(1, Buffer.from("file:///Users/ssalb/ntwine", "utf8")),
    )
    seed.prepare("INSERT INTO kv (k, v) VALUES ('state', 'healthy')").run()
    seed.close()
    const validBytes = snapshotSqliteFile(seedPath)

    installAgyConversationDb({
      destPath,
      data: validBytes,
      maps: [{ from: "/Users/ssalb/ntwine", to: "/home/ssalb/ntwine" }],
    })
    writeFileSync(`${destPath}-wal`, Buffer.from("stale-wal"))
    writeFileSync(`${destPath}-shm`, Buffer.from("stale-shm"))

    // Attempt to overwrite with a corrupt DB: must throw and leave destPath intact with no leftover temp files.
    const corruptBytes = Buffer.from("SQLite format 3\0" + "Z".repeat(4096))
    assert.throws(
      () =>
        installAgyConversationDb({
          destPath,
          data: corruptBytes,
          maps: [{ from: "/Users/ssalb/ntwine", to: "/home/ssalb/ntwine" }],
        }),
      /malformed|not a database|integrity/i,
    )
    assert.equal(readdirSync(installDir).filter((name) => name.includes(".ntwine-tmp-")).length, 0)
    // Remove the fake stale sidecars we placed before reading back the untouched healthy DB.
    rmSync(`${destPath}-wal`, { force: true })
    rmSync(`${destPath}-shm`, { force: true })
    verifySqliteIntegrity(destPath)
    const preserved = new Database(destPath, { readonly: true })
    try {
      const row = preserved.prepare("SELECT v FROM kv WHERE k = 'state'").get() as { v: string } | undefined
      assert.equal(row?.v, "healthy")
    } finally {
      preserved.close()
    }

    // Re-installing a valid DB clears stale sidecars and relocates paths atomically.
    writeFileSync(`${destPath}-wal`, Buffer.from("stale-wal"))
    writeFileSync(`${destPath}-shm`, Buffer.from("stale-shm"))
    installAgyConversationDb({
      destPath,
      data: readFileSync(seedPath),
      maps: [{ from: "/Users/ssalb/ntwine", to: "/home/ssalb/ntwine" }],
    })
    assert.equal(existsSync(`${destPath}-wal`), false)
    assert.equal(existsSync(`${destPath}-shm`), false)
    const relocated = new Database(destPath, { readonly: true })
    try {
      const meta = Buffer.from(
        (relocated.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get() as { data: Uint8Array }).data,
      )
      assert.deepEqual(meta, ldField(1, Buffer.from("file:///home/ssalb/ntwine", "utf8")))
    } finally {
      relocated.close()
    }
  })
})
