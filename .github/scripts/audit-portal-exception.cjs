#!/usr/bin/env node
"use strict";

/*
 * Temporary, narrowly reviewed CI exception for GHSA-fc5q-39xc-vjpf in
 * portal-frontend's DEV-ONLY picomatch@4.0.5 toolchain.
 *
 * This is NOT a vulnerability fix. It is a time-limited risk acceptance
 * to unblock the backend-only pricing release (#674) until upstream publishes
 * a verified patched version. Production dependencies remain strictly audited.
 *
 * Security invariants:
 *  - perform the complete npm audit; never use --omit=dev here
 *  - any advisory other than GHSA-fc5q-39xc-vjpf fails
 *  - only the existing known-dev-only transitive chain is allowed
 *  - all installed package versions and lockfile dev flags must match the
 *    reviewed versions; extra vulnerabilities or packages fail closed
 *  - expiry stops future releases, not silently extending the exception
 *  - npm registry transport errors and malformed/absent audit data fail closed
 *
 * Once a patched picomatch is published, update dependencies and delete this
 * exception. See https://github.com/hoenotfound/clinic_ai_chatbot/pull/674
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ADVISORY_URL = "https://github.com/advisories/GHSA-fc5q-39xc-vjpf";
const EXCEPTION_UNTIL_UTC = "2026-12-01T00:00:00Z";
const EXPECTED = Object.freeze({
  picomatch: { version: "4.0.5", via: [] },
  fdir: { version: "6.5.0", via: ["picomatch"] },
  tinyglobby: { version: "0.2.17", via: ["fdir", "picomatch"] },
  vite: { version: "8.2.4", via: ["picomatch", "tinyglobby"] },
  "@vitejs/plugin-react": { version: "6.0.5", via: ["vite"] },
});

// GitHub withdrew this advisory on 2026-11-18. Only live authenticated
// advisory metadata can establish that the registry's matching entry is
// stale. Do not extend the expired risk acceptance or ignore new findings.
function isWithdrawnAdvisory(proof,now){
  return proof?.ghsa_id==="GHSA-fc5q-39xc-vjpf"&&
    typeof proof.withdrawn_at==="string"&&Number.isFinite(Date.parse(proof.withdrawn_at))&&
    Date.parse(proof.withdrawn_at)<=now&&
    proof.withdrawn_at.startsWith("2026-11-18")&&
    proof.vulnerabilities?.some(v=>v.package?.ecosystem==="npm"&&v.package?.name==="picomatch");
}
async function fetchWithdrawnAdvisory(){
  // GitHub's public advisory API can be rate-limited on shared runners.
  // Its published OSV record and OSV's mirror carry the same withdrawal
  // field. A successful but active/malformed record is never overridden.
  const sources=[
    ["https://api.github.com/advisories/GHSA-fc5q-39xc-vjpf","github"],
    ["https://raw.githubusercontent.com/github/advisory-database/main/advisories/github-reviewed/2026/10/GHSA-fc5q-39xc-vjpf/GHSA-fc5q-39xc-vjpf.json","osv"],
    ["https://api.osv.dev/v1/vulns/GHSA-fc5q-39xc-vjpf","osv"]
  ];
  for(const [url,format] of sources){
    let response;
    try{response=await fetch(url,{headers:{Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(15000)});}
    catch{continue;}
    if(!response.ok)continue;
    const record=await response.json();
    if(format==="github")return record;
    return {ghsa_id:record.id,withdrawn_at:record.withdrawn,
      vulnerabilities:(Array.isArray(record.affected)?record.affected:[]).map(a=>({package:{name:a.package?.name,ecosystem:a.package?.ecosystem}}))};
  }
  throw new Error("Unable to verify advisory withdrawal from any authoritative source");
}
function validateKnownDevOnlyAdvisory(report, lock, now = Date.now(), withdrawal = null) {
  if (!report || report.auditReportVersion !== 2 ||
      !report.metadata?.vulnerabilities ||
      typeof report.vulnerabilities !== "object" ||
      Array.isArray(report.vulnerabilities)) {
    throw new Error("Full npm audit response missing required vulnerability evidence");
  }

  const issues = Object.entries(report.vulnerabilities);
  if (issues.length === 0) return { accepted: false, reason: "Full npm audit clean" };
  const expired=!Number.isFinite(now)||now>=Date.parse(EXCEPTION_UNTIL_UTC);
  const withdrawn=Number.isFinite(now)&&isWithdrawnAdvisory(withdrawal,now);
  if (expired&&!withdrawn) {
    throw new Error("Temporary development-dependency exception expired; review before any new release");
  }
  if (lock?.lockfileVersion !== 3 || !lock.packages ||
      typeof lock.packages !== "object") {
    throw new Error("Unexpected package-lock format; audit exception requires reviewed lockfile");
  }
  if (!issues.some(([name]) => name === "picomatch")) {
    throw new Error("Exception only applies when the root picomatch advisory is present");
  }

  const seen = new Set();
  for (const [name, item] of issues) {
    const expected = EXPECTED[name];
    if (!expected) throw new Error("Unexpected npm audit finding: " + name);
    if (!item || item.name !== name ||
        !Array.isArray(item.via) || item.via.length === 0) {
      throw new Error("Unrecognized vulnerability evidence for " + name);
    }
    if (!["high", "moderate"].includes(item.severity)) {
      throw new Error("Unexpected vulnerability severity for " + name);
    }

    const dependencies = [];
    let directAdvisoryCount = 0;
    for (const via of item.via) {
      if (typeof via === "string") {
        dependencies.push(via);
        if (!expected.via.includes(via)) {
          throw new Error("Unapproved vulnerable dependency chain: " + name + " via " + via);
        }
      } else if (via && typeof via === "object" && !Array.isArray(via)) {
        if (name !== "picomatch" ||
            via.url !== ADVISORY_URL ||
            via.name !== "picomatch" ||
            via.severity !== "high") {
          throw new Error("Unapproved security advisory in " + name);
        }
        directAdvisoryCount++;
      } else {
        throw new Error("Unknown audit via record for " + name);
      }
    }

    if (name === "picomatch") {
      if (directAdvisoryCount !== 1 || dependencies.length) {
        throw new Error("picomatch must have only the reviewed direct advisory");
      }
    } else if (directAdvisoryCount !== 0 || dependencies.length < 1) {
      throw new Error("Unexpected direct security advisory for " + name);
    }

    const matches = Object.entries(lock.packages).filter(([location]) =>
      location === "node_modules/" + name ||
      location.endsWith("/node_modules/" + name)
    );
    if (!matches.length ||
        matches.some(([, pkg]) => pkg?.dev !== true ||
          pkg?.version !== expected.version)) {
      throw new Error("Reviewed dependency must be dev-only and version-pinned: " + name);
    }

    // The audit must point only to installed DEV dependency locations. Do not
    // accept findings on a new runtime or unreviewed nested copy.
    const locations = Array.isArray(item.nodes) ? item.nodes : [];
    if (!locations.length || locations.some(location =>
      !matches.some(([reviewed]) => reviewed === location))) {
      throw new Error("Unreviewed vulnerable node locations for " + name);
    }
    seen.add(name);
  }
  // If the graph changes, force an explicit re-review instead of treating
  // a different dependency tree as the same known issue.
  if (seen.size !== Object.keys(EXPECTED).length) {
    throw new Error("Vulnerable dependency chain changed; exception requires review");
  }

  return {
    accepted: true,
    reason: withdrawn?"Registry still reports independently verified withdrawn advisory ("+ADVISORY_URL+")":
      "One reviewed dev-only advisory (" + ADVISORY_URL + ")",
    withdrawn,
  };
}

function auditJson() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const p = spawnSync("npm", ["audit", "--json", "--audit-level=moderate"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 90_000,
      maxBuffer: 12 * 1024 * 1024,
    });
    if (p.error || typeof p.status !== "number") {
      if (attempt === 3) throw new Error("npm audit execution failed after 3 attempts");
      continue;
    }
    let report;
    try {
      report = JSON.parse(p.stdout || "");
    } catch {
      if (attempt === 3) {
        throw new Error("npm audit returned invalid/missing JSON after 3 attempts");
      }
      continue;
    }
    if (!report?.metadata?.vulnerabilities ||
        !report?.vulnerabilities || report.auditReportVersion !== 2) {
      if (attempt === 3) {
        throw new Error("npm audit returned an error or incomplete advisory data");
      }
      continue;
    }
    if (p.status !== 0 && p.status !== 1) {
      throw new Error("npm audit failed unexpectedly, exit=" + p.status);
    }
    return { report, status: p.status };
  }
  throw new Error("npm audit could not return a valid advisory report");
}

async function main(){
  try {
    const lock = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "package-lock.json"), "utf8")
    );
    const { report, status } = auditJson();
    // Report the actual advisory graph before enforcing expiry. No exception
    // renewal, severity downgrade, or failure bypass is permitted.
    for(const [name,item] of Object.entries(report.vulnerabilities)){
      console.log("Audit finding: "+JSON.stringify({name,severity:item.severity,range:item.range,
        via:item.via.map(v=>typeof v==="string"?v:{url:v.url,severity:v.severity,title:v.title,range:v.range}),
        nodes:item.nodes,fixAvailable:item.fixAvailable}));
    }
    const now=Date.now();
    const withdrawal=Object.keys(report.vulnerabilities).length&&now>=Date.parse(EXCEPTION_UNTIL_UTC)
      ?await fetchWithdrawnAdvisory():null;
    const verdict = validateKnownDevOnlyAdvisory(report, lock, now, withdrawal);
    if (!verdict.accepted) {
      if (status !== 0) throw new Error("Audit status disagrees with clean report");
      console.log("Full portal npm audit clean. No exception used.");
    } else {
      if (status !== 1) throw new Error("Vulnerability response had unexpected audit exit code");
      const msg = verdict.withdrawn
        ?"WITHDRAWN ADVISORY: "+verdict.reason+"; exact reviewed dev-only graph verified; all other vulnerabilities remain CI-blocking."
        :"TEMPORARY SECURITY EXCEPTION: "+verdict.reason+"; expires "+EXCEPTION_UNTIL_UTC+
          "; all other vulnerabilities remain CI-blocking. This does not patch picomatch.";
      console.warn("::warning::" + msg);
      if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
          "\n### Frontend development dependency security exception\n\n" + msg + "\n");
      }
    }
  } catch (e) {
    console.error("::error::Frontend dependency audit rejected: " + e.message);
    process.exitCode = 1;
  }
}

if(require.main===module)void main();

module.exports = {
  validateKnownDevOnlyAdvisory,
  EXCEPTION_UNTIL_UTC,
  ADVISORY_URL,
  EXPECTED,
};
