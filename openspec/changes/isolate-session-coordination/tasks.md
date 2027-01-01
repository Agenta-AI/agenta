## 1. Characterize existing behavior
- [x] 1.1 Run competing starts, watcher replacement, loss, retry and stale stop tests against Redis.
- [x] 1.2 Verify approval resume and durable replay with duplicate or missed notifications.

## 2. Isolate coordination
- [x] 2.1 Inject the protocol and Redis implementation into all three services at the entrypoints that construct them.
- [x] 2.2 Repeat the behavior checks and run session regression tests.
