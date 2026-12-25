"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const express = require("express");
const multer = require("multer");
const { verifiedPostgresOptions } = require("../src/db/postgresTls");
const { databasePoolOptions } = require("../src/db/db");
const { buildOpsPoolConfig } = require("../src/ops/db");
const { buildMetaRouterPoolConfig } = require("../src/metaRouter/db");
const { singleFileMultipartLimits } = require("../src/middleware/multipartLimits");

test("remote pg clients verify certificates despite legacy or insecure connection URL options", () => {
  for (const query of ["sslmode=require", "sslmode=disable", "sslmode=no-verify", "ssl=0",
    "ssl=no-verify", "sslmode=require&uselibpqcompat=true", "sslnegotiation=direct&sslmode=require"]) {
    const connectionString = "postgresql://u:p@db.example.com/db?application_name=clinic&" + query;
    const options = databasePoolOptions({ DATABASE_URL: connectionString, NODE_ENV: "production" });
    const client = new Client(options);
    assert.deepEqual(client.connectionParameters.ssl, { rejectUnauthorized: true }, query);
    assert.equal(client.connectionParameters.application_name, "clinic");
    if (query.includes("sslnegotiation=direct")) {
      assert.equal(client.connectionParameters.sslnegotiation, "direct");
    }
  }
});

test("only non-deployed, explicitly loopback development connections can omit TLS", () => {
  const url = "postgresql://u:p@localhost/db?sslmode=disable";
  assert.equal(new Client(verifiedPostgresOptions(url, {})).connectionParameters.ssl, false);
  for (const env of [{ NODE_ENV: "production" }, { NODE_ENV: "staging" }, { RENDER: "true" }]) {
    assert.deepEqual(new Client(verifiedPostgresOptions(url, env)).connectionParameters.ssl,
      { rejectUnauthorized: true });
  }
  assert.deepEqual(new Client(verifiedPostgresOptions(url + "&host=db.example.com", {})).connectionParameters.ssl,
    { rejectUnauthorized: true });
});

test("production Ops and embedded Meta router cannot turn off database certificate validation", () => {
  const url = "postgresql://u:p@db.example.com/db?ssl=0";
  assert.deepEqual(new Client(buildMetaRouterPoolConfig({
    META_ROUTER_DATABASE_URL: url, RENDER: "true",
  })).connectionParameters.ssl, { rejectUnauthorized: true });
  assert.throws(() => buildOpsPoolConfig({
    OPS_DATABASE_URL: url, OPS_DATABASE_SSL_REJECT_UNAUTHORIZED: "false", RENDER: "true",
  }), /cannot be disabled/);
  assert.throws(() => buildMetaRouterPoolConfig({
    META_ROUTER_DATABASE_URL: url, META_ROUTER_DATABASE_SSL_REJECT_UNAUTHORIZED: "false", NODE_ENV: "production",
  }), /cannot be disabled/);
});

test("multipart policy accepts ordinary staff uploads but rejects excess or nested fields", async (t) => {
  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: singleFileMultipartLimits(1024) }).single("media");
  app.post("/upload", upload, (req, res) => res.json({ fields: req.body, size: req.file.size }));
  app.use((err, _req, res, _next) => res.status(400).json({ code: err.code }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/upload";
  function form(fields, fileSize = 10) {
    const data = new FormData();
    for (const [key, val] of fields) data.append(key, val);
    data.append("media", new Blob([Buffer.alloc(fileSize)], { type: "image/png" }), "sample.png");
    return data;
  }
  const send = data => fetch(url, { method: "POST", body: data });
  const allowed = await send(form([["caption", "hello"], ["values", '{"1":"name"}']]));
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).size, 10);
  const nested = await send(form([["values[0]", "name"]]));
  assert.equal(nested.status, 400);
  assert.equal((await nested.json()).code, "LIMIT_FIELD_NESTING");
  const excess = await send(form(Array.from({ length: 11 }, (_, i) => ["field" + i, "x"])));
  assert.equal(excess.status, 400);
  assert.equal((await excess.json()).code, "LIMIT_FIELD_COUNT");
  const large = await send(form([], 1025));
  assert.equal(large.status, 400);
  assert.equal((await large.json()).code, "LIMIT_FILE_SIZE");
});
