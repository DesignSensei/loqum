// scripts/validate-track4-source.cjs

// Offline compilation and route-reference audit. Never starts the application.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const childProcess = require("node:child_process");
const repositoryRoot = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "..");
const ejs = require(path.join(repositoryRoot, "node_modules/ejs"));

function listRepositoryFiles(argumentsList) {
  const output = childProcess.execFileSync(
    "git",
    ["-c", "core.quotepath=false", ...argumentsList, "-z"],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }
  );

  return [...new Set(output.split("\0").filter(Boolean))]
    .filter((relativePath) => {
      const absolutePath = path.join(repositoryRoot, relativePath);

      return fs.existsSync(absolutePath) &&
        fs.statSync(absolutePath).isFile();
    })
    .sort();
}

const repositoryFiles = listRepositoryFiles([
  "ls-files",
  "--cached",
  "--others",
  "--exclude-standard",
]);
const validationErrors = [];
let javascriptFileCount = 0;
let templateFileCount = 0;
let controllerReferenceCount = 0;
let viewReferenceCount = 0;
let scriptReferenceCount = 0;

for (const relativePath of repositoryFiles) {
  const isTemplate = relativePath.endsWith(".ejs");
  const isApplicationJavascript =
    /^(controllers|services|middleware|routes|utils|models|config|constants|jobs|tests|scripts|public\/js)\/.*\.(js|cjs)$/.test(
      relativePath
    ) || relativePath === "server.js";
  if (!isTemplate && !isApplicationJavascript) continue;
  const absolutePath = path.join(repositoryRoot, relativePath);
  const source = fs.readFileSync(absolutePath, "utf8");

  try {
    if (isTemplate) {
      ejs.compile(source, { filename: absolutePath });
      templateFileCount += 1;
      for (const scriptlet of source.matchAll(/<%(?![=-])[\s\S]*?%>/g)) {
        if (/\b(?:const|let)\s+\w+/.test(scriptlet[0])) {
          validationErrors.push(`${relativePath}: variable declaration inside EJS`);
        }
      }
    } else {
      new vm.Script(source, { filename: relativePath });
      javascriptFileCount += 1;
    }
  } catch (error) {
    validationErrors.push(`${relativePath}: ${error.message}`);
  }

  if (/^(controllers|middleware)\//.test(relativePath)) {
    // Include constants and helper/factory view names, not only literal res.render calls.
    const viewNames = new Set([
      ...Array.from(source.matchAll(/\.render\(\s*["']([^"']+)["']/g), (match) => match[1]),
      ...Array.from(
        source.matchAll(
          /["']((?:admin|employer|professional|jobs|auth|onboarding|account|layouts|errors)\/[a-zA-Z0-9_/-]+)["']/g
        ),
        (match) => match[1]
      ),
    ]);
    for (const viewName of viewNames) {
      viewReferenceCount += 1;
      const renderCall = [null, viewName];
      if (!fs.existsSync(path.join(repositoryRoot, "views", `${renderCall[1]}.ejs`))) {
        validationErrors.push(`${relativePath}: missing rendered view ${renderCall[1]}`);
      }
    }
  }

  if (isTemplate || /^(controllers|middleware)\//.test(relativePath)) {
    for (const asset of source.matchAll(/(?:src=["']|src:\s*["'])(\/js\/[^"'<>\s]+\.js)["']/g)) {
      scriptReferenceCount += 1;
      if (!fs.existsSync(path.join(repositoryRoot, "public", asset[1]))) {
        validationErrors.push(`${relativePath}: missing browser script ${asset[1]}`);
      }
    }
  }

  if (relativePath.startsWith("routes/")) {
    const controllers = new Map();
    for (const importStatement of source.matchAll(
      /const\s+(\w+Controller)\s*=\s*require\(["']([^"']+)["']\)/g
    )) {
      controllers.set(
        importStatement[1],
        fs.readFileSync(
          path.resolve(path.dirname(absolutePath), `${importStatement[2]}.js`),
          "utf8"
        )
      );
    }
    for (const reference of source.matchAll(/(\w+Controller)\.(\w+)/g)) {
      const controllerSource = controllers.get(reference[1]);
      if (!controllerSource) continue;
      controllerReferenceCount += 1;
      if (!new RegExp(`exports\\.${reference[2]}\\s*=`).test(controllerSource)) {
        validationErrors.push(`${relativePath}: missing controller export ${reference[0]}`);
      }
    }
  }
}

console.log(
  JSON.stringify(
    {
      javascriptFileCount,
      templateFileCount,
      controllerReferenceCount,
      viewReferenceCount,
      scriptReferenceCount,
      validationErrors,
    },
    null,
    2
  )
);
process.exitCode = validationErrors.length ? 1 : 0;
