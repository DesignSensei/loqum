// tests/infrastructure/startup-efficiency.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { performance } = require("node:perf_hooks");

const source = fs.readFileSync(
  path.resolve(__dirname, "../../server.js"),
  "utf8"
);

const flush = () => new Promise(setImmediate);

function fixture({
  production = false,
  fail = false,
} = {}) {
  const calls = [];
  const handlers = {};
  const client = {};

  const connection = {
    readyState: 0,

    name: "loqum_demo",

    getClient() {
      assert.equal(this.readyState, 1);
      return client;
    },
  };

  let finish;
  let reject;

  const collectionP = new Promise((resolve, fail) => {
    finish = resolve;
    reject = fail;
  });

  const store = {
    collectionP,

    close() {
      throw new Error(
        "Shared client must not be closed by store"
      );
    },
  };

  let storeOptions;
  let sessionOptions;

  const middleware = () => {};

  const http = {
    listening: true,

    close(callback) {
      calls.push("http-close");
      this.listening = false;
      callback();
    },
  };

  const app = {
    locals: {},
    set() {},
    disable() {},

    use(...args) {
      calls.push(
        args[0] === "/webhooks"
          ? "webhooks"
          : args[0] === middleware
            ? "middleware"
            : args[0]
      );
    },

    listen(port, host, callback) {
      calls.push("listen");

      setImmediate(callback);

      return http;
    },
  };

  const express = Object.assign(
    () => app,
    {
      urlencoded: () => middleware,
      json: () => middleware,
      static: () => middleware,
    }
  );

  const process = {
    env: {
      NODE_ENV: production
        ? "production"
        : "development",

      BACKGROUND_JOBS_ENABLED: "true",

      SESSION_SECRET: "test",
    },

    on(event, callback) {
      handlers[event] = callback;
    },

    exit(code) {
      calls.push("exit:" + code);
    },
  };

  const dependencies = {
    path,

    "node:perf_hooks": {
      performance,
    },

    dotenv: {
      config() {},
    },

    express,

    "express-session": options => {
      sessionOptions = options;

      calls.push("session");

      return middleware;
    },

    "connect-mongo": {
      default: {
        create(options) {
          storeOptions = options;

          calls.push("store");

          return store;
        },
      },
    },

    "method-override": () => middleware,

    "express-ejs-layouts": middleware,

    "@dr.pogodin/csurf": () => middleware,

    "cookie-parser": () => middleware,

    passport: {
      initialize: () => middleware,

      session: () => middleware,
    },

    mongoose: {
      connection,

      async disconnect() {
        calls.push("disconnect");

        connection.readyState = 0;
      },
    },

    "./config/db": async () => {
      calls.push("connect");

      if (fail) {
        finish();

        throw new Error("connect failed");
      }

      connection.readyState = 1;
    },

    "./config/passport": () => {
      calls.push("passport");
    },

    "./jobs": {
      startBackgroundJobs() {
        calls.push("jobs-start");
      },

      stopBackgroundJobs() {
        calls.push("jobs-stop");
      },
    },

    "./utils/logger": {
      info(message) {
        calls.push(message);
      },

      error(message) {
        calls.push(message);
      },
    },

    "./middleware/viewLocalsMiddleware": middleware,

    "./middleware/notificationMiddleware": {
      attachNotificationLocals: middleware,
    },

    "./middleware/errorHandler": {
      notFoundHandler: middleware,

      errorHandler: middleware,
    },
  };

  vm.runInNewContext(source, {
    process,

    __dirname: "/fixture",

    require(name) {
      if (name === "./config/socialMetadata") {
        return require("../../config/socialMetadata");
      }

      if (name.startsWith("./routes/")) {
        return middleware;
      }

      assert.ok(name in dependencies, name);

      return dependencies[name];
    },
  });

  return {
    calls,
    handlers,
    client,
    store,
    finish,
    reject,

    get storeOptions() {
      return storeOptions;
    },

    get sessionOptions() {
      return sessionOptions;
    },
  };
}

test(
  "session store shares connected client and waits for storage readiness",

  async () => {
    const f = fixture();

    await flush();

    assert.equal(
      f.storeOptions.client,
      f.client
    );

    assert.equal(
      f.storeOptions.dbName,
      "loqum_demo"
    );

    assert.equal(
      f.storeOptions.collectionName,
      "sessions"
    );

    assert.equal(
      "mongoUrl" in f.storeOptions,
      false
    );
    assert.equal(f.storeOptions.autoRemove, "disabled");

    assert.ok(!f.calls.includes("listen"));

    f.finish();

    await flush();
    await flush();

    assert.ok(
      f.calls.indexOf("webhooks") <
        f.calls.indexOf("session")
    );

    assert.ok(
      f.calls.indexOf("session") <
        f.calls.indexOf("passport")
    );

    assert.ok(
      f.calls.indexOf("passport") <
        f.calls.indexOf("listen")
    );

    assert.equal(
      f.sessionOptions.store,
      f.store
    );

    assert.equal(
      f.sessionOptions.name,
      "connect.sid"
    );

    assert.equal(
      f.sessionOptions.cookie.maxAge,
      604800000
    );

    assert.equal(
      f.sessionOptions.cookie.httpOnly,
      true
    );

    assert.equal(
      f.sessionOptions.cookie.sameSite,
      "lax"
    );

    assert.equal(
      f.sessionOptions.cookie.secure,
      false
    );

    assert.equal(
      f.sessionOptions.resave,
      false
    );

    assert.equal(
      f.sessionOptions.saveUninitialized,
      false
    );

    assert.ok(
      !f.calls.includes("jobs-start")
    );

    assert.ok(
      f.calls.some(
        x =>
          typeof x === "string" &&
          x.startsWith("Application ready (")
      )
    );
  }
);

test(
  "production retains secure cookie, job startup and single client shutdown",

  async () => {
    const f = fixture({
      production: true,
    });

    await flush();

    f.finish();

    await flush();
    await flush();

    assert.equal(
      f.sessionOptions.cookie.secure,
      true
    );

    assert.ok(
      f.calls.indexOf("listen") <
        f.calls.indexOf("jobs-start")
    );

    f.handlers.SIGTERM();

    await flush();

    assert.ok(
      f.calls.indexOf("jobs-stop") <
        f.calls.indexOf("disconnect")
    );

    assert.equal(
      f.calls.filter(
        x => x === "disconnect"
      ).length,
      1
    );

    assert.ok(
      f.calls.includes("exit:0")
    );
  }
);

test(
  "database failure prevents store and HTTP initialization",

  async () => {
    const f = fixture({
      fail: true,
    });

    await flush();

    assert.ok(
      !f.calls.includes("store")
    );

    assert.ok(
      !f.calls.includes("listen")
    );

    assert.ok(
      f.calls.includes("exit:1")
    );
  }
);

test(
  "session storage failure prevents HTTP startup and closes client",

  async () => {
    const f = fixture();

    await flush();

    f.reject(
      new Error("Session collection initialization failure")
    );

    await flush();

    assert.ok(
      !f.calls.includes("listen")
    );

    assert.ok(
      f.calls.includes("disconnect")
    );

    assert.ok(
      f.calls.includes("exit:1")
    );
  }
);
