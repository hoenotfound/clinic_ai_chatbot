"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const express = require("express");
const multer = require("multer");
const { verifiedPostgresOptions } = require("../src/db/postgresTls");
const { databasePoolOptions } = require("../src/db/db");
const { buildOpsPoolConfig, withoutConnectionStringSslOptions } = require("../src/ops/db");
const { inspect } = require("node:util");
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

test("malformed PostgreSQL URLs never attach username, password, or raw input to errors", () => {
  const password = "synthetic-secret-not-for-logs";
  const invalid = "postgresql://synthetic-user:" + password + "@[invalid/db";
  for (const parse of [
    () => verifiedPostgresOptions(invalid, { NODE_ENV: "production" }),
    () => buildOpsPoolConfig({ OPS_DATABASE_URL: invalid, NODE_ENV: "production" }),
    () => withoutConnectionStringSslOptions(invalid),
  ]) {
    assert.throws(parse, error => {
      assert.match(error.message, /Invalid PostgreSQL connection URL/);
      assert.equal(error.input, undefined);
      assert.equal(error.cause, undefined);
      for (const logged of [JSON.stringify(error), inspect(error), error.stack]) {
        assert.ok(!logged.includes(password));
        assert.ok(!logged.includes("synthetic-user"));
      }
      return true;
    });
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

test("public branding HTTP routes sign the exact GET or HEAD operation and reject unknown slots", async (t) => {
  const base = "https://pub-" + "a".repeat(32) + ".r2.dev/";
  const settings = {
    CLIENT_SLUG: "neutro-sense-tcm",
    R2_BUCKET_NAME: "da-chatbot-neutro-sense-tcm-media",
    CLIENT_LOGO_URL: base + "neutro-logo-1200.png",
    CLIENT_APP_ICON_180_URL: base + "neutro-app-180.png",
    CLIENT_APP_ICON_192_URL: base + "neutro-app-192.png",
    CLIENT_APP_ICON_512_URL: base + "neutro-app-512.png",
    R2_ACCOUNT_ID: "synthetic-account",
    R2_ACCESS_KEY_ID: "synthetic-key",
    R2_SECRET_ACCESS_KEY: "synthetic-secret",
  };
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const app = express();
  app.use("/api/auth", require("../src/routes/auth"));
  const storage = require("../src/services/mediaStorageService");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/api/auth/branding/assets/";
  const slots = { logo: "neutro-logo-1200.png", "icon-180": "neutro-app-180.png",
    "icon-192": "neutro-app-192.png", "icon-512": "neutro-app-512.png" };
  for (const method of ["GET", "HEAD"]) {
    for (const [slot, key] of Object.entries(slots)) {
      const response = await fetch(url + slot, { method, redirect: "manual" });
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const location = new URL(response.headers.get("location"));
      const at = location.searchParams.get("X-Amz-Date").replace(
        /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
        "$1-$2-$3T$4:$5:$6Z"
      );
      const sign = method === "HEAD" ? storage.createPresignedHeadUrl : storage.createPresignedGetUrl;
      assert.equal(location.href, sign(key, { expiresSeconds: 600, now: new Date(at) }));
    }
    for (const slot of ["messages%2F123%2Fphoto.png", "__proto__", "constructor"]) {
      const response = await fetch(url + slot, { method, redirect: "manual" });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("location"), null);
    }
  }
});
