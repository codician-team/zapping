#!/usr/bin/env node
// Zapping in the terminal. This file only checks the Node version, in syntax
// that older versions can read, and hands over.
var major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error("Zapping needs Node 20 or newer. This is Node " + process.versions.node + ". Get a current one from https://nodejs.org.");
  process.exit(2);
} else {
  import("./main.js").then(function (m) { return m.main(process.argv.slice(2)); });
}
