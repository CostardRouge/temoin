# Observability — health, watchdog, alerts, boot reports

Read before touching `/api/health`, the notification channels, the lifecycle markers, or when asked "why did it restart?".

## The homelab's Grafana watches Témoin; the watchdog goes (2026-11-30)

**Decision** (the owner): Témoin's silence is detected by the homelab's own Prometheus + Grafana + ntfy (`CostardRouge/homelab`, `install/monitoring/`, `docs/monitoring.md`), not by a dead-man's switch. Témoin exposes its collection health as Prometheus metrics; Grafana's rules alert on a `played` with no success for too long, an account to reconnect, a long 429 cooldown, a new gap; "A metrics source is down" and the cAdvisor container rules already cover the process. `WATCHDOG_URL` is then removed (code, System row, README). **Why**: a hobby project whose data is not exploited yet; holes are acceptable. And in production neither `WATCHDOG_URL` nor `NTFY_URL` was set (homelab snapshot 2026-11-30), so Témoin raised no alert at all — the homelab already watched the box. **The known blind spot, accepted**: Grafana, Prometheus and ntfy run on the same OptiPlex as Témoin, so a power cut, a network or tunnel outage or a frozen host alerts nobody — the case the old watchdog was written for (ntfy only delivers what something chose to send; a dead host sends nothing). An external monitor of the whole homelab (Grafana's always-firing alert to an off-host service, notifying through anything but the OptiPlex's ntfy) is a later phase, the owner's call. **How to apply**: do not reintroduce a Témoin-only heartbeat; an off-host check, when it comes, belongs to the homelab and covers every service.

## `/api/health` is deliberately almost empty (2026-08-20)

**Decision**: it returns `{status, auth_mode}` and nothing else. **Why**: it used to return collector timestamps and per-type event counters while being **public** — enough to leak listening volume and activity windows to anyone who could reach the port. That detail moved to `/api/status`, behind the session gate. The Docker healthcheck only ever needed liveness. **How to apply**: do not enrich `/api/health`; add to `/api/status` instead. Since 2026-11-27 `/health` is the same handler under the conventional name (`app/health/route.ts`), because the Home Lab's Portainer stack probed it and the probe once rode the login redirect into an outage (`deployment.md`).

## ntfy carries what is actionable, throttled (2026-08-20)

Revoked token (high priority, tapping opens the dashboard), failed run, failed backup, detected gap. Each **kind** is throttled to one message per `NTFY_THROTTLE_HOURS` (default 6) through `poller_state`, and an all-clear follows recovery. **Why throttled**: a revoked token would otherwise notify every 30 minutes forever, and an alert channel that cries constantly stops being read. **How to apply**: a new alert picks an existing `NotifyKind` or adds one — it does not bypass `notifyOnce`.

**Non-ASCII trap**: HTTP header values are ByteStrings, so any character above U+00FF makes `fetch()` throw and would silently kill *every* notification — the one failure whose symptom is "no alerts". Titles and tags are therefore RFC 2047 base64-encoded when non-ASCII (`encodeHeader`); the message travels in the body and needs no encoding. Keep that encoding when touching headers.

## Every restart is labelled with how the previous one ended (2026-08-20)

**Decision**: `lib/server/lifecycle.ts` stamps `process.alive_at` (+ RSS) every minute, records signals and crashes in `poller_state`, and at each boot reads the previous run's markers back and announces the verdict in the log and on ntfy. **Why**: from inside the process the three ways to die look nothing alike — a **signal** (docker stop, redeploy, host reboot) is observable and writes a marker; an **exception** is observable for one last synchronous moment; a **SIGKILL** (kernel OOM-killer, `docker kill`, power cut) is observable by nobody, and its only possible trace is the *absence* of the other two markers next to a recent alive stamp. A "random" restart becomes a labelled one. **How to apply**: `reportBoot` is synchronous on purpose — `register()` awaits it during boot, and ntfy delivery must not be able to delay or hang startup; `notify()` never throws.

## Unhandled rejections must not kill the process (2026-08-20)

**Decision** (`0675100`): the process guards log and alert on an unhandled promise rejection instead of letting Node's default post-v15 policy kill the process. **Why**: for an unattended collector, one stray promise otherwise becomes a full outage — dead UI, dead scheduler, container restart, and the 502/404 window that comes with it. **How to apply**: keep serving; do not "restore correct behaviour" by removing the handler.

## A stalled process is as bad as a dead one, and harder to see (2026-08-20)

The `/api/export` incident (`67f6c16`): a synchronous full-table pass inside the process that serves the UI stalled the event loop long enough to burn the healthcheck's retry budget without dying, which the proxy read as death. That is why the export streams in bounded batches, why the raw purge is capped per call, and why migration `0007` adds the index those age queries need. **How to apply**: anything that touches the whole table from inside the server process must be batched — see `docs/memory/data-model.md`.
