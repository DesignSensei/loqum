// tests/infrastructure/database-availability.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");

const names = ["shiftCaseDeadlineScheduler","shiftLifecycleScheduler","shiftSettlementScheduler","withdrawalReversalScheduler","employerRefundBatchScheduler","providerEventRetryScheduler","dvaReconciliationScheduler","subscriptionLifecycleScheduler","facilityPermitActivationScheduler","jobPublicationExpiryScheduler"];

function fixture({
  ready = true,
  dvaWork,
  failStartup = false,
} = {}) {
  const connection = new EventEmitter();

  connection.readyState = ready ? 1 : 0;
  connection.db = {};

  const logs = [];
  const timers = new Set();

  let calls = 0;

  const logger = Object.fromEntries(
    ["info", "warn", "error"].map(level => [
      level,
      message => logs.push({ level, message }),
    ])
  );

  const mongoose = { connection };

  const dvaService = {
    async reconcileDueEmployerDVAs(options) {
      calls++;

      return dvaWork
        ? dvaWork(options)
        : { reconciled: 0 };
    },
  };

  let guard;

  const modules = {};

  function load(file, dependencies = {}) {
    const module = { exports: {} };

    vm.runInNewContext(
      fs.readFileSync(
        path.join(root, file),
        "utf8"
      ),

      {
        module,
        exports: module.exports,

        require(name) {
          if (name in dependencies) {
            return dependencies[name];
          }

          if (name === "mongoose") return mongoose;

          if (name === "../utils/logger") return logger;

          if (name === "./databaseAvailability") return guard;

          if (name === "node:crypto") return require(name);

          if (name === "../services/dvaService") return dvaService;

          if (name.startsWith("../")) return {};

          throw new Error(
            "Unexpected dependency: " + name
          );
        },

        setInterval(fn, ms) {
          const handle = {
            fn,
            ms,
            unref() {},
          };

          timers.add(handle);

          return handle;
        },

        clearInterval(handle) {
          timers.delete(handle);
        },
      },

      {
        filename: file,
      }
    );

    return module.exports;
  }

  guard = load(
    "jobs/databaseAvailability.js"
  );

  for (const name of names) {
    modules[name] = load(
      "jobs/" + name + ".js"
    );
  }

  if (failStartup) {
    modules.shiftSettlementScheduler.start = () => {
      throw new Error("Fixture startup failure");
    };
  }

  const registry = load(
    "jobs/index.js",

    Object.fromEntries(
      names.map(name => [
        "./" + name,
        modules[name],
      ])
    )
  );

  return {
    connection,
    guard,
    modules,
    registry,
    logs,
    timers,

    calls: () => calls,

    change(state, event) {
      connection.readyState = state;

      if (event) {
        connection.emit(event);
      }
    },
  };
}

function transitionLogs(f) {
  return f.logs.filter(
    entry => entry.message.startsWith("MongoDB")
  );
}

function flush() {
  return new Promise(setImmediate);
}

// Test every registered scheduler independently.

for (const name of names) {
  test(
    name + " skips offline before acquiring locks or calling services",

    async () => {
      const f = fixture({
        ready: false,
      });

      const result = await f.modules[name].runOnce();

      assert.equal(result.skipped, true);

      assert.equal(
        result.reason,
        "database_unavailable"
      );

      assert.equal(
        f.modules[name].isRunning,
        false
      );

      assert.equal(f.logs.length, 0);
      assert.equal(f.calls(), 0);
      assert.equal(f.timers.size, 0);
    }
  );
}

test(
  "connection transitions log once; duplicate events do not spam",

  () => {
    const f = fixture();

    f.guard.startMonitoring();
    f.guard.startMonitoring();

    assert.equal(
      f.connection.listenerCount("disconnected"),
      1
    );

    assert.equal(f.guard.canRun(), true);

    f.change(0, "disconnected");
    f.change(0, "close");

    for (let i = 0; i < 20; i++) {
      assert.equal(f.guard.canRun(), false);
    }

    f.change(1, "connected");
    f.change(1, "reconnected");

    assert.equal(f.guard.canRun(), true);

    assert.deepEqual(
      transitionLogs(f).map(x => x.level),
      ["warn", "info"]
    );
  }
);

test(
  "connecting, disconnecting and missing database handle all fail closed",

  () => {
    const f = fixture();

    for (const state of [0, 2, 3]) {
      f.change(state);

      assert.equal(
        f.guard.canRun(),
        false
      );
    }

    f.change(1);

    f.connection.db = undefined;

    assert.equal(
      f.guard.canRun(),
      false
    );
  }
);

test(
  "startup offline logs once and resumes at next existing timer tick",

  async () => {
    const f = fixture({
      ready: false,
    });

    f.registry.startBackgroundJobs();

    await flush();

    assert.equal(f.calls(), 0);

    assert.equal(
      f.timers.size,
      names.length
    );

    const timer =
      f.modules.dvaReconciliationScheduler.intervalHandle;

    timer.fn();

    await flush();

    assert.equal(f.calls(), 0);

    f.change(1, "connected");
    f.change(1, "reconnected");

    assert.equal(f.calls(), 0);

    assert.equal(
      f.timers.size,
      names.length
    );

    timer.fn();

    await flush();

    assert.equal(f.calls(), 1);

    assert.deepEqual(
      transitionLogs(f).map(x => x.level),
      ["warn", "info"]
    );

    f.registry.stopBackgroundJobs();

    assert.equal(f.timers.size, 0);
  }
);

test(
  "in-flight run keeps overlap guard through outage and reconnection",

  async () => {
    let finish;

    const f = fixture({
      dvaWork: () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    });

    const scheduler =
      f.modules.dvaReconciliationScheduler;

    const running = scheduler.runOnce();

    assert.equal(scheduler.isRunning, true);

    f.change(0, "disconnected");

    assert.equal(
      (await scheduler.runOnce()).reason,
      "database_unavailable"
    );

    f.change(1, "reconnected");

    assert.equal(
      (await scheduler.runOnce()).skipped,
      true
    );

    assert.equal(f.calls(), 1);

    assert.equal(
      scheduler.isRunning,
      true
    );

    finish({
      reconciled: 0,
    });

    await running;

    assert.equal(
      scheduler.isRunning,
      false
    );
  }
);

test(
  "non-connectivity failures retain original error logging",

  async () => {
    const f = fixture({
      dvaWork: () => {
        throw new Error("Fixture domain error");
      },
    });

    assert.equal(
      (
        await f.modules.dvaReconciliationScheduler.runOnce()
      ).failed,

      true
    );

    assert.equal(
      f.logs.filter(x => x.level === "error").length,
      1
    );
  }
);

test(
  "intentional stop removes all timers and listeners; reconnect cannot restart jobs",

  async () => {
    const f = fixture();

    f.registry.startBackgroundJobs();

    await flush();

    assert.equal(f.calls(), 1);

    f.registry.stopBackgroundJobs();

    for (const event of [
      "connected",
      "reconnected",
      "disconnected",
      "close",
    ]) {
      assert.equal(
        f.connection.listenerCount(event),
        0
      );
    }

    f.change(0, "disconnected");
    f.change(1, "reconnected");

    assert.equal(f.timers.size, 0);
    assert.equal(f.calls(), 1);

    assert.equal(
      transitionLogs(f).length,
      0
    );
  }
);

test(
  "registry startup failure cleans up timers and listeners",

  () => {
    const f = fixture({
      failStartup: true,
    });

    assert.throws(
      () => f.registry.startBackgroundJobs(),
      /Fixture startup failure/
    );

    assert.equal(
      f.timers.size,
      0
    );

    for (const event of [
      "connected",
      "reconnected",
      "disconnected",
      "close",
    ]) {
      assert.equal(
        f.connection.listenerCount(event),
        0
      );
    }
  }
);
