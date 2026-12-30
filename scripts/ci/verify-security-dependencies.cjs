const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "../..");
const backend = createRequire(path.join(root, "apps/backend/package.json"));
const sdk = createRequire(
  backend.resolve("@modelcontextprotocol/sdk/client/index.js"),
);
const ajv = createRequire(sdk.resolve("ajv"));
const express = createRequire(sdk.resolve("express"));
const rateLimit = createRequire(sdk.resolve("express-rate-limit"));
const ui = createRequire(path.join(root, "packages/ui/package.json"));
const shadcn = createRequire(ui.resolve("shadcn"));
const dotenvx = createRequire(shadcn.resolve("@dotenvx/dotenvx"));
const tsMorph = createRequire(shadcn.resolve("ts-morph"));
const tsMorphCommon = createRequire(tsMorph.resolve("@ts-morph/common"));
const minimatch10 = createRequire(tsMorphCommon.resolve("minimatch"));
const eslintConfig = createRequire(
  path.join(root, "packages/eslint-config/package.json"),
);
const eslint = createRequire(eslintConfig.resolve("eslint"));
const eslintMinimatch = createRequire(eslint.resolve("minimatch"));
const mocha = createRequire(
  createRequire(path.join(root, "packages/security-braces/package.json")).resolve(
    "mocha",
  ),
);
// @streamdown/math is ESM-only, so it has no CommonJS entry to resolve.
const streamdownMath = createRequire(
  fs.realpathSync(
    path.join(root, "apps/web/node_modules/@streamdown/math/package.json"),
  ),
);
const sidecar = createRequire(
  path.join(root, "apps/desktop/sandbox-sidecar/package.json"),
);
const sandboxRuntime = createRequire(
  sidecar.resolve("@anthropic-ai/sandbox-runtime"),
);
const publisher = createRequire(
  path.join(root, "packages/builtin-tool-publish-artifact/package.json"),
);
const domToPptx = createRequire(publisher.resolve("dom-to-pptx"));
const fontEditor = createRequire(domToPptx.resolve("fonteditor-core"));

function patchedDependency(parent, name, version) {
  let directory = path.dirname(parent.resolve(name));
  while (directory !== path.dirname(directory)) {
    const metadata = path.join(directory, "package.json");
    if (fs.existsSync(metadata)) {
      const data = JSON.parse(fs.readFileSync(metadata, "utf8"));
      if (data.name === name) {
        assert.ok(
          fs
            .realpathSync(directory)
            .startsWith(fs.realpathSync(root) + path.sep),
        );
        assert.equal(
          data.version,
          version,
          name + " must use the reviewed security patch",
        );
        return parent(name);
      }
    }
    directory = path.dirname(directory);
  }
  throw new Error("Could not identify installed package " + name);
}

const uri = patchedDependency(ajv, "fast-uri", "3.1.9");
for (const value of [
  "http://[::not-valid]/private",
  "http://[fc00::not-hex]/private",
  "http://%256c%256f%2563%2561%256c%2568%256f%2573%2574/",
  "%2f%2fevil.example:/pwn",
  "%u002f%u002fevil.example:/pwn",
]) {
  assert.ok(
    uri.parse(value).error,
    "Invalid URI must carry an error: " + value,
  );
  assert.equal(
    uri.normalize(value),
    value,
    "Invalid input must not become a different authority",
  );
}
assert.equal(
  uri.resolve("https://safe.example/", "//bücher.example/"),
  "https://xn--bcher-kva.example/",
);
// GHSA-qw65-cvwx-89v3: a port that is not digits must not inject authority.
let serialized;
try {
  serialized = uri.serialize({
    scheme: "http",
    host: "trusted.example",
    port: "@127.0.0.1:8124",
    path: "/app",
  });
} catch {
  serialized = undefined;
}
assert.ok(
  serialized === undefined ||
    new URL(serialized).hostname === "trusted.example",
  "A malformed port must not move the authority: " + serialized,
);
// GHSA-58mr-gqgx-xq4g: an unclosed bracket in the host is reported rather
// than returned as a host that no HTTP client would reach, and a bracket that
// parses cleanly names the host a client does reach.
for (const value of [
  "http://[127.0.0.1/app",
  "http://[evil.example/",
  "http://a@[127.0.0.1/",
]) {
  assert.ok(
    uri.parse(value).error,
    "An unclosed bracket in the host must be reported: " + value,
  );
}
assert.equal(
  uri.parse("http://[@127.0.0.1/").host,
  new URL("http://[@127.0.0.1/").hostname,
);
// GHSA-hrr3-gc8f-f4qj: a percent-encoded host in a scheme-relative reference
// is case-folded like its literal spelling, so host checks cannot be evaded.
assert.equal(uri.parse("//%41.com").host, "a.com");
assert.equal(uri.equal("//%41.com", "//a.com"), true);

const { Address4, Address6 } = patchedDependency(
  rateLimit,
  "ip-address",
  "10.7.4",
);
// GHSA-rpw4-54j3-4h4q: link-local is the whole fe80::/10.
for (const value of ["fe80::1", "fe81::1", "febf::1"]) {
  assert.equal(new Address6(value).isLinkLocal(), true, value);
}
assert.equal(new Address6("fec0::1").isLinkLocal(), false);
// GHSA-2vr4-cq9g-pvrc: the NAT64 local-use prefix 64:ff9b:1::/48 is private.
for (const value of ["64:ff9b:1:7f00:0:100::", "64:ff9b:1:a9fe:a9:fe00::"]) {
  assert.equal(new Address6(value).isPrivate(), true, value);
}
assert.equal(new Address6("2001:4860:4860::8888").isPrivate(), false);
// GHSA-j6r3-76f7-8jcv: an address is never inside a network of the other
// family, even when the leading bits agree.
assert.equal(
  new Address6("a00::1").isInSubnet(new Address4("10.0.0.0/8")),
  false,
);
assert.equal(
  new Address4("32.0.0.1").isInSubnet(new Address6("2000::/3")),
  false,
);
assert.equal(
  new Address4("10.1.2.3").isInSubnet(new Address4("10.0.0.0/8")),
  true,
);
assert.equal(
  new Address6("2001:db8::1").isInSubnet(new Address6("2001:db8::/32")),
  true,
);
// GHSA-h3mg-xc3c-68pw: an oversized string is rejected before the parser
// builds a diagnostic proportional to it.
assert.throws(
  () => new Address6("!".repeat(1 << 20)),
  (error) =>
    error.name === "AddressError" &&
    error.message.length < 100 &&
    !error.parseMessage,
);
assert.equal(Address6.isValid("1".repeat(1 << 20)), false);
// GHSA-rxp7-6hxx-x8q5: a zone identifier is matched before the length limit,
// and `%` repeated ahead of a line terminator made that match quadratic. The
// vulnerable releases take over 20 seconds on this input and patched ones
// take milliseconds, so the bound leaves room for a slow runner.
const zoneStarted = Date.now();
assert.throws(
  () => new Address6("%".repeat(200000) + "\n"),
  (error) => error.name === "AddressError",
);
assert.equal(Address6.isValid("%".repeat(200000) + "\n"), false);
const zoneElapsed = Date.now() - zoneStarted;
assert.ok(zoneElapsed < 2000, "zone identifier took " + zoneElapsed + "ms");
assert.equal(new Address6("fe80::1%eth0").zone, "%eth0");
assert.equal(
  new Address6("0000:0000:0000:0000:0000:ffff:255.255.255.255/56").subnetMask,
  56,
);

// brace-expansion 5.x is the only line left: every minimatch consumer (eslint,
// typescript-estree, ts-morph) resolves minimatch 11, which depends on it.
const braceExpansionLines = [
  [
    "5.0.12",
    patchedDependency(minimatch10, "brace-expansion", "5.0.12").expand,
  ],
  [
    "5.0.12",
    patchedDependency(eslintMinimatch, "brace-expansion", "5.0.12").expand,
  ],
];
for (const [version, expand] of braceExpansionLines) {
  const label = "brace-expansion " + version + ": ";
  // GHSA-6j4f-fj2g-mc7p and GHSA-qhr7-859c-m2p7: chained, comma-heavy and
  // nested groups must not exhaust the stack.
  for (const [name, pattern] of [
    ["chained groups", "{" + "{a},".repeat(7000) + "b}"],
    ["one large comma set", "{{x}," + "a,".repeat(125000) + "b}"],
    ["nested comma members", "{a,".repeat(4000) + "z" + "}".repeat(4000)],
    ["nested single set", "{".repeat(3200) + "a,b" + "}".repeat(3200)],
  ]) {
    assert.doesNotThrow(() => expand(pattern), label + name);
  }
  // GHSA-q2hr-2g5m-vwhr: each `{a},b}` rewrite rescans the whole pattern, so
  // the patched releases cap the rewrites and return the rest literally. The
  // vulnerable releases take several seconds on this input and patched ones
  // take milliseconds, so the bound leaves room for a slow runner.
  const started = Date.now();
  expand("{a}" + "}".repeat(64000) + ",z}");
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, label + "`{a},b}` rewrite took " + elapsed + "ms");
  // Ordinary patterns keep their Bash semantics.
  assert.deepEqual(expand("a{b,c{d,e}}f{1..3}"), [
    "abf1",
    "abf2",
    "abf3",
    "acdf1",
    "acdf2",
    "acdf3",
    "acef1",
    "acef2",
    "acef3",
  ]);
  assert.deepEqual(expand("{a},b}"), ["a}", "b"]);
  assert.deepEqual(expand("src/**/*.{ts,tsx}"), [
    "src/**/*.ts",
    "src/**/*.tsx",
  ]);
}

// GHSA-3wwx-pv8p-q78v (WebSocket crash), GHSA-xjj6-f33q-929c (unhandled error
// on excessive content-encodings) and GHSA-4qv8-2p9j-2685 (unbounded
// EventSource parser memory) are not safely reproducible here, so both undici
// lines are held to their reviewed patch releases.
patchedDependency(backend, "undici", "6.29.1");
patchedDependency(dotenvx, "undici", "7.30.1");

patchedDependency(dotenvx, "systeminformation", "5.33.16");

// GHSA-g3hv-75wg-m249 (minimatch globParts amplification),
// GHSA-p9q2-3w37-w9wr (minimatch superlinear pattern compile) and
// GHSA-3g3m-2fjr-6pw4 (glob ignores abort during async walks) need
// attacker-controlled patterns or signals that only dev tooling would see, so
// every consumer is held to the reviewed releases. minimatch 11 must keep the
// named export that eslint and typescript-estree call from CommonJS.
for (const consumer of [minimatch10, eslintMinimatch, mocha]) {
  const { minimatch } = patchedDependency(consumer, "minimatch", "11.0.31");
  assert.equal(minimatch("src/a/b.ts", "src/**/*.ts"), true);
  assert.equal(minimatch("src/a/b.js", "src/**/*.ts"), false);
}
const { globSync } = patchedDependency(mocha, "glob", "14.0.7");
assert.ok(Array.isArray(globSync("package.json", { cwd: root })));

// node-tar advisories up to 8.1.8: GHSA-q6pp-gp3x-fc7h, GHSA-qxp6-2fh7-hvwj,
// GHSA-5vw7-xqq4-x9hg and GHSA-4fq2-59rh-c7cw, all on reading or extracting
// archives. The only consumer is the Daytona SDK, which builds archives with
// `tar.create` and never extracts.
const daytonaSdk = createRequire(
  createRequire(backend.resolve("@langchain/daytona")).resolve("@daytona/sdk"),
);
assert.equal(
  typeof patchedDependency(daytonaSdk, "tar", "8.2.3").create,
  "function",
);

// GHSA-m5mm-p8h7-m29v: a serialized function whose source ends in a bare
// `</script` was emitted unescaped. Only mocha (dev tooling) serializes, but the
// release is held and the original proof of concept must stay escaped.
const serialize = patchedDependency(mocha, "serialize-javascript", "7.1.4");
function endsInScriptTag() {}
endsInScriptTag.toString = () => "function f(){ return 1 }//</script";
assert.ok(!serialize({ endsInScriptTag }, { space: 2 }).includes("</script"));

// GHSA-238p-pmpm-9mq7: an inherited Object.prototype.trust was read as the
// caller's `trust` option, turning on javascript: links in rendered math. The
// chat renderer reaches KaTeX through @streamdown/math.
const katex = patchedDependency(streamdownMath, "katex", "0.18.10");
assert.match(katex.renderToString("x^2 + \\frac{a}{b}"), /katex-html/);
Object.prototype.trust = true;
try {
  assert.doesNotMatch(
    katex.renderToString("\\href{javascript:alert(1)}{x}", {
      throwOnError: false,
    }),
    /href="javascript:/,
  );
} finally {
  delete Object.prototype.trust;
}

// node-forge 1.4.2 closed the 1.4.0 signature-verification advisories,
// including GHSA-86w9-cpqp-85rv, which the audit gate used to ignore. 1.4.3
// closes GHSA-w4xr-hqv8-ch44, GHSA-6cv4-p8m7-4r25 and GHSA-j8rw-jp99-435v.
// 1.4.4 closes GHSA-w73w-hhm4-q25p; 1.4.5 only adds more hardening. 1.5.0
// closes GHSA-9qhm-wq3j-j774 and six more certificate advisories; 1.6.0 closes
// GHSA-77vm-jqgc-x9wh, GHSA-v3vf-h8hh-9hjq and GHSA-pfg3-2pqj-6j84.
patchedDependency(sandboxRuntime, "node-forge", "1.6.0");
const qs = patchedDependency(express, "qs", "6.16.1");
assert.throws(
  () =>
    qs.parse("a[]=1,2,3,4", {
      comma: true,
      arrayLimit: 3,
      throwOnLimitExceeded: true,
    }),
  /Array limit exceeded/,
);
// GHSA-6pq8-jhm2-2vcw: comma serialization must not crash on attacker-owned
// non-callable toString properties, with either encoder path.
for (const encodeValuesOnly of [false, true]) {
  assert.doesNotThrow(() =>
    qs.stringify({ a: [{ toString: "not-a-function" }] }, {
      arrayFormat: "comma", encodeValuesOnly,
    }),
  );
}
const hostileObject = qs.parse("a[constructor][isBuffer]=not-a-function", {
  plainObjects: true,
});
assert.equal(
  qs.stringify(hostileObject),
  "a%5Bconstructor%5D%5BisBuffer%5D=not-a-function",
);
assert.deepEqual(qs.parse("a[]=1,2", { comma: true, arrayLimit: 3 }), {
  a: [["1", "2"]],
});

const { DOMImplementation, XMLSerializer } = patchedDependency(
  fontEditor,
  "@xmldom/xmldom",
  "0.8.15",
);
const document = new DOMImplementation().createDocument(null, "root", null);
const serializer = new XMLSerializer();
assert.equal(
  serializer.serializeToString(document.createEntityReference("safe")),
  "&safe;",
);
assert.throws(
  () => document.createEntityReference("safe; <injected/> &x"),
  /Invalid character/,
);

// GHSA-cg2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr, GHSA-qm7q-q8h9-jg8q,
// GHSA-hrxw-jjj6-2g2j and their low-severity siblings need a DOM, which neither
// consumer brings to Node, so both DOMPurify consumers are held to the reviewed
// release.
const preview = createRequire(path.join(root, "packages/preview/package.json"));
const fileViewer = createRequire(
  preview.resolve("@file-viewer/core/package.json"),
);
patchedDependency(fileViewer, "dompurify", "3.5.0");
// @streamdown/mermaid is ESM-only and exports no package.json.
const streamdownMermaid = createRequire(
  fs.realpathSync(
    path.join(root, "apps/web/node_modules/@streamdown/mermaid/package.json"),
  ),
);
const mermaid = createRequire(streamdownMermaid.resolve("mermaid"));
patchedDependency(mermaid, "dompurify", "3.5.0");

console.log(
  "Patched npm dependency versions and their advisory regressions passed.",
);

// The formerly vulnerable braces implementation must resolve through the
// actual SDK consumer chain, including its normal glob behavior.
require("./verify-security-braces.cjs");

// Handlebars 4.7.10 fixes the AST validation bypass in GHSA-8r5x-fm3f-whwj.
const parsers = createRequire(
  path.join(root, "packages/builtin-document-parsers/package.json"),
);
const classic = createRequire(
  parsers.resolve("@langchain/classic/package.json"),
);
const handlebars = patchedDependency(classic, "handlebars", "4.7.10");
assert.equal(
  handlebars.compile("Hello {{name}}")({ name: "<world>" }),
  "Hello &lt;world&gt;",
);
const invalidAst = {
  type: "Program",
  body: [
    {
      type: "BlockStatement",
      path: {
        type: "PathExpression",
        data: false,
        depth: 0,
        parts: ["missingHelper"],
        original: "missingHelper",
      },
      params: [],
      program: {
        type: "Program",
        blockParams: {
          length: "(globalThis.__swHandlebarsInjected = true, 0)",
        },
        body: [],
      },
      openStrip: { open: false, close: false },
      inverseStrip: { open: false, close: false },
      closeStrip: { open: false, close: false },
    },
  ],
};
const astLocation = {
  start: { line: 1, column: 0 },
  end: { line: 1, column: 20 },
};
invalidAst.loc = astLocation;
invalidAst.body[0].loc = astLocation;
invalidAst.body[0].path.loc = astLocation;
invalidAst.body[0].program.loc = astLocation;
globalThis.__swHandlebarsInjected = false;
try {
  assert.throws(() => handlebars.compile(invalidAst)({}));
  assert.equal(
    globalThis.__swHandlebarsInjected,
    false,
    "Invalid AST must never execute JavaScript",
  );
} finally {
  delete globalThis.__swHandlebarsInjected;
}

console.log("Handlebars patch and normal template behavior verified.");
