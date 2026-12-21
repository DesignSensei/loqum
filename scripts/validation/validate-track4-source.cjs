// scripts/validation/validate-track4-source.cjs

"use strict";

// Offline source compilation and reference validation.
// Does not start the application or connect to the database.

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const childProcess = require("node:child_process");

const repositoryRoot = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");

const ejs = require(path.join(repositoryRoot, "node_modules/ejs"));

/* ─────────────────────────────── VALIDATION RESULTS ─────────────────────────────── */

const validationErrors = [];

const counts = {
  javascriptFileCount: 0,
  templateFileCount: 0,
  controllerReferenceCount: 0,
  viewReferenceCount: 0,
  scriptReferenceCount: 0,
};

/* ─────────────────────────────── REPOSITORY FILES ─────────────────────────────── */

// Include tracked files and untracked files that Git does not ignore.

function listRepositoryFiles() {
  const output = childProcess.execFileSync(
    "git",

    ["-c", "core.quotepath=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],

    {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }
  );

  const files = output.split("\0").filter(Boolean);

  return [...new Set(files)]
    .filter((relativePath) => {
      const absolutePath = path.join(repositoryRoot, relativePath);

      return fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
    })
    .sort();
}

function isApplicationJavascript(relativePath) {
  const sourcePattern =
    /^(controllers|services|middleware|routes|utils|models|config|constants|jobs|tests|scripts|public\/js)\/.*\.(js|cjs)$/;

  return relativePath === "server.js" || sourcePattern.test(relativePath);
}

function isControllerOrMiddleware(relativePath) {
  return /^(controllers|middleware)\//.test(relativePath);
}

/* ─────────────────────────────── JAVASCRIPT VALIDATION ─────────────────────────────── */

// Compile JavaScript without executing application code.

function validateJavascript(relativePath, source) {
  new vm.Script(source, {
    filename: relativePath,
  });

  counts.javascriptFileCount += 1;
}

/* ─────────────────────────────── EJS VALIDATION ─────────────────────────────── */

// Presentation data should be prepared by controllers,
// view services and shared backend helpers.
//
// Templates may display values, iterate through collections
// and conditionally render prepared content.

function validateTemplateDeclarations(relativePath, source) {
  // Inspect ordinary scriptlets, escaped expressions
  // and unescaped expressions, including partial calls.
  //
  // Exclude EJS comments and literal opening tags.

  const tags = /<%(?![#%])[-=_]?([\s\S]*?)%>/g;

  const declarations = /\b(?:const|let|var)\s+(?=[\w$]|[\[{])/g;

  for (const tag of source.matchAll(tags)) {
    const content = tag[1];

    const offset = tag.index + tag[0].length - content.length - 2;

    for (const declaration of content.matchAll(declarations)) {
      const position = offset + declaration.index;

      const line = source.slice(0, position).split("\n").length;

      validationErrors.push(`${relativePath}:${line}: variable declaration inside EJS`);
    }
  }
}

function validateTemplate(relativePath, absolutePath, source) {
  ejs.compile(source, {
    filename: absolutePath,
  });

  counts.templateFileCount += 1;

  validateTemplateDeclarations(relativePath, source);
}

/* ─────────────────────────────── VIEW REFERENCES ─────────────────────────────── */

// Check direct render calls and view names declared
// through constants or controller helper functions.

function validateViewReferences(relativePath, source) {
  const renderPattern = /\.render\(\s*["']([^"']+)["']/g;

  const viewPattern =
    /["']((?:admin|employer|professional|jobs|auth|onboarding|account|layouts|errors)\/[a-zA-Z0-9_/-]+)["']/g;

  const viewNames = new Set();

  for (const match of source.matchAll(renderPattern)) {
    viewNames.add(match[1]);
  }

  for (const match of source.matchAll(viewPattern)) {
    viewNames.add(match[1]);
  }

  for (const viewName of viewNames) {
    counts.viewReferenceCount += 1;

    const viewPath = path.join(repositoryRoot, "views", `${viewName}.ejs`);

    if (!fs.existsSync(viewPath)) {
      validationErrors.push(`${relativePath}: missing rendered view ${viewName}`);
    }
  }
}

/* ─────────────────────────────── BROWSER SCRIPT REFERENCES ─────────────────────────────── */

// Check browser scripts referenced by templates,
// controllers and middleware.

function validateScriptReferences(relativePath, source) {
  const scriptPattern = /(?:src=["']|src:\s*["'])(\/js\/[^"'<>\s]+\.js)["']/g;

  for (const match of source.matchAll(scriptPattern)) {
    const scriptUrl = match[1];

    counts.scriptReferenceCount += 1;

    const scriptPath = path.join(repositoryRoot, "public", scriptUrl);

    if (!fs.existsSync(scriptPath)) {
      validationErrors.push(`${relativePath}: missing browser script ${scriptUrl}`);
    }
  }
}

/* ─────────────────────────────── CONTROLLER IMPORTS ─────────────────────────────── */

// Read imported controller source without loading
// controller dependencies or executing application code.

function collectControllerImports(relativePath, absolutePath, source) {
  const controllers = new Map();

  const importPattern = /const\s+(\w+Controller)\s*=\s*require\(["']([^"']+)["']\)/g;

  for (const match of source.matchAll(importPattern)) {
    const controllerName = match[1];

    const importPath = match[2];

    const controllerFile = importPath.endsWith(".js") ? importPath : `${importPath}.js`;

    const controllerPath = path.resolve(path.dirname(absolutePath), controllerFile);

    if (!fs.existsSync(controllerPath)) {
      validationErrors.push(`${relativePath}: missing controller file ${controllerFile}`);

      continue;
    }

    const controllerSource = fs.readFileSync(controllerPath, "utf8");

    controllers.set(controllerName, controllerSource);
  }

  return controllers;
}

/* ─────────────────────────────── CONTROLLER REFERENCES ─────────────────────────────── */

// Confirm that controller methods referenced by routes
// are exported by their respective controller files.

function validateControllerReferences(relativePath, absolutePath, source) {
  const controllers = collectControllerImports(relativePath, absolutePath, source);

  const referencePattern = /(\w+Controller)\.(\w+)/g;

  for (const reference of source.matchAll(referencePattern)) {
    const controllerName = reference[1];

    const methodName = reference[2];

    const controllerSource = controllers.get(controllerName);

    if (controllerSource === undefined) {
      continue;
    }

    counts.controllerReferenceCount += 1;

    const exportPattern = new RegExp(`exports\\.${methodName}\\s*=`);

    if (!exportPattern.test(controllerSource)) {
      validationErrors.push(`${relativePath}: missing controller export ${reference[0]}`);
    }
  }
}

/* ─────────────────────────────── FILE VALIDATION ─────────────────────────────── */

function validateFile(relativePath) {
  const isTemplate = relativePath.endsWith(".ejs");

  const isJavascript = isApplicationJavascript(relativePath);

  if (!isTemplate && !isJavascript) {
    return;
  }

  const absolutePath = path.join(repositoryRoot, relativePath);

  const source = fs.readFileSync(absolutePath, "utf8");

  // Validate source syntax and template conventions.

  try {
    if (isTemplate) {
      validateTemplate(relativePath, absolutePath, source);
    } else {
      validateJavascript(relativePath, source);
    }
  } catch (error) {
    validationErrors.push(`${relativePath}: ${error.message}`);
  }

  // Validate rendered view references.

  if (isControllerOrMiddleware(relativePath)) {
    validateViewReferences(relativePath, source);
  }

  // Validate browser script references.

  if (isTemplate || isControllerOrMiddleware(relativePath)) {
    validateScriptReferences(relativePath, source);
  }

  // Validate controller methods referenced by routes.

  if (relativePath.startsWith("routes/")) {
    validateControllerReferences(relativePath, absolutePath, source);
  }
}

/* ─────────────────────────────── VALIDATION REPORT ─────────────────────────────── */

function printValidationReport() {
  const report = {
    ...counts,
    validationErrors,
  };

  console.log(JSON.stringify(report, null, 2));
}

/* ─────────────────────────────── EXECUTION ─────────────────────────────── */

function main() {
  const repositoryFiles = listRepositoryFiles();

  for (const relativePath of repositoryFiles) {
    try {
      validateFile(relativePath);
    } catch (error) {
      validationErrors.push(`${relativePath}: ${error.message}`);
    }
  }

  printValidationReport();

  process.exitCode = validationErrors.length ? 1 : 0;
}

try {
  main();
} catch (error) {
  console.error("Source validation failed:", error.message);

  process.exitCode = 1;
}
