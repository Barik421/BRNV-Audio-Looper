#!/usr/bin/env node
// Verifies the release version is consistent everywhere it appears.
// package.json is the single source: tauri.conf.json reads it directly; the
// Cargo crate version and the Microsoft Store (MSIX) version must match it.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8")).version;
const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
const cargo = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync("src-tauri/Cargo.toml", "utf8"))?.[1];

const errors = [];
if (!/^\d+\.\d+\.\d+$/.test(pkg)) errors.push(`package.json version "${pkg}" must be MAJOR.MINOR.PATCH (Store versions cannot carry pre-release tags).`);
if (conf !== "../package.json" && conf !== pkg) errors.push(`tauri.conf.json version "${conf}" should be "../package.json".`);
if (cargo !== pkg) errors.push(`src-tauri/Cargo.toml version "${cargo}" does not match package.json "${pkg}".`);

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
// MSIX requires four parts; the last one is reserved by the Store and must be 0.
console.log(`Version ${pkg} OK — Microsoft Store package version: ${pkg}.0`);
