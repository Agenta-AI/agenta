{{/*
Expand the name of the chart.
*/}}
{{- define "agenta.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "agenta.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Chart label value.
*/}}
{{- define "agenta.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels.
*/}}
{{- define "agenta.labels" -}}
helm.sh/chart: {{ include "agenta.chart" . }}
{{ include "agenta.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels.
*/}}
{{- define "agenta.selectorLabels" -}}
app.kubernetes.io/name: {{ include "agenta.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* ================================================================
   Component enabled flags (default true).
   ================================================================ */}}
{{- define "agenta.api.enabled" -}}
{{- $v := (default dict .Values.api).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.services.enabled" -}}
{{- $v := (default dict .Values.services).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.agentRunner.enabled" -}}
{{- $v := (default dict .Values.agentRunner).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.supertokens.enabled" -}}
{{- $v := (default dict (include "agenta.values" . | fromYaml).supertokens).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.cron.enabled" -}}
{{- $v := (default dict .Values.cron).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.alembic.enabled" -}}
{{- $v := (default dict .Values.alembic).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.postgresql.enabled" -}}
{{- $v := (default dict .Values.postgresql).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.redisVolatile.enabled" -}}
{{- $v := (default dict .Values.redisVolatile).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.redisDurable.enabled" -}}
{{- $v := (default dict .Values.redisDurable).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- /* Store (durable object store). Opt-in: off unless store.enabled=true. */ -}}
{{- define "agenta.store.enabled" -}}
{{- $v := (default dict .Values.store).enabled -}}
{{- if kindIs "invalid" $v }}false{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- /* Bundle SeaweedFS as the store backend (only when store is on AND not external). */ -}}
{{- define "agenta.seaweedfs.enabled" -}}
{{- $mounts := default dict .Values.store -}}
{{- if eq (include "agenta.store.enabled" .) "true" -}}
{{- $v := (default dict $mounts.seaweedfs).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- else }}false{{- end }}
{{- end }}
{{- define "agenta.seaweedfs.image" -}}
{{- $img := default dict (default dict (default dict .Values.store).seaweedfs).image -}}
{{- printf "%s:%s" (default "chrislusf/seaweedfs" $img.repository) (default "4.47" $img.tag) -}}
{{- end }}
{{- define "agenta.seaweedfs.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict (default dict .Values.store).seaweedfs).image).pullPolicy }}{{- end }}
{{- define "agenta.seaweedfs.port" -}}{{ default 8333 (default dict (default dict .Values.store).seaweedfs).port }}{{- end }}
{{- /* FUSE for the runner's local sandboxes. Default true, which is the behavior the chart
       always had. Set agentRunner.fuse.enabled=false on a cluster that forbids SYS_ADMIN or
       a hostPath mount of /dev/fuse, such as GKE Autopilot; use the Daytona provider there. */ -}}
{{- define "agenta.agentRunner.fuse.enabled" -}}
{{- $v := (default dict (default dict .Values.agentRunner).fuse).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.workerStreams.enabled" -}}
{{- $v := (default dict .Values.workerStreams).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.workerQueues.enabled" -}}
{{- $v := (default dict .Values.workerQueues).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}
{{- define "agenta.ingress.enabled" -}}
{{- $v := (default dict .Values.ingress).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}

{{/* ================================================================
   Replicas (default 1).
   ================================================================ */}}
{{- define "agenta.api.replicas" -}}{{ default 1 (default dict .Values.api).replicas }}{{- end }}
{{- define "agenta.webMobile.replicas" -}}{{ default 1 (default dict .Values.webMobile).replicas }}{{- end }}
{{- define "agenta.services.replicas" -}}{{ default 1 (default dict .Values.services).replicas }}{{- end }}
{{- define "agenta.agentRunner.replicas" -}}{{ default 1 (default dict .Values.agentRunner).replicas }}{{- end }}
{{- define "agenta.supertokens.replicas" -}}{{ default 1 (default dict (include "agenta.values" . | fromYaml).supertokens).replicas }}{{- end }}
{{- /* cron runs supercronic, which doesn't coordinate across replicas:
       N replicas = every scheduled job fires N times. Hard-set to 1.
       The values key is kept as documentation; we ignore user overrides. */ -}}
{{- define "agenta.cron.replicas" -}}1{{- end }}
{{- define "agenta.workerStreams.replicas" -}}{{ default 1 (default dict .Values.workerStreams).replicas }}{{- end }}
{{- define "agenta.workerQueues.replicas" -}}{{ default 1 (default dict .Values.workerQueues).replicas }}{{- end }}

{{/* ================================================================
   Workers (gunicorn worker count, default 2).
   ================================================================ */}}
{{- define "agenta.api.workers" -}}{{ default 2 (default dict .Values.api).workers }}{{- end }}
{{- define "agenta.services.workers" -}}{{ default 2 (default dict .Values.services).workers }}{{- end }}

{{/* ================================================================
   Ports (defaults).
   ================================================================ */}}
{{- define "agenta.api.port" -}}{{ default 8000 (default dict .Values.api).port }}{{- end }}
{{- /* The private port: the api's second listener, for the admin and maintenance routes.
       The Ingress never names it. One value feeds the gunicorn bind, the container port,
       the api-private Service, the NetworkPolicy and AGENTA_API_PRIVATE_PORT. */ -}}
{{- define "agenta.api.privatePort" -}}{{ default 8001 (default dict .Values.api).privatePort }}{{- end }}
{{- define "agenta.webMobile.port" -}}{{ default 3000 (default dict .Values.webMobile).port }}{{- end }}
{{- define "agenta.services.port" -}}{{ default 80 (default dict .Values.services).port }}{{- end }}
{{- define "agenta.agentRunner.port" -}}{{ default 8765 (default dict .Values.agentRunner).port }}{{- end }}
{{- /* Bind address for the runner (AGENTA_RUNNER_HOST). The runner defaults to 127.0.0.1,
       which no probe and no other pod can reach. Always 0.0.0.0 here unless overridden. */ -}}
{{- define "agenta.agentRunner.host" -}}{{ default "0.0.0.0" (default dict .Values.agentRunner).host }}{{- end }}

{{- /* Whether the runner's sandbox providers include `local`. A local sandbox is a process inside
       the runner pod that started it, and no other pod can reach it. */ -}}
{{- define "agenta.agentRunner.localProviderEnabled" -}}
{{- has "local" (default (list "local") (default dict (default dict .Values.agentRunner).providers).enabled) -}}
{{- end }}

{{- define "agenta.agentRunner.terminationGracePeriodSeconds" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- if hasKey $runner "terminationGracePeriodSeconds" }}{{ $runner.terminationGracePeriodSeconds }}{{ else }}300{{ end -}}
{{- end }}

{{- /* Whether the runner Deployment uses the Recreate strategy: an explicit agentRunner.strategy
       says so, and without one the local provider does (see runner-deployment.yaml). */ -}}
{{- define "agenta.agentRunner.recreates" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- if $runner.strategy -}}
{{- eq (toString $runner.strategy.type) "Recreate" -}}
{{- else -}}
{{- include "agenta.agentRunner.localProviderEnabled" . -}}
{{- end -}}
{{- end }}

{{- /* AGENTA_RUNNER_SHUTDOWN_WAIT_SECONDS: how long a stopping runner pod lets its running turns
       finish before it cancels them. With RollingUpdate the new pod is already ready, and the
       default leaves 100 s of the grace period for what comes around the wait: the 10 s preStop
       delay, the cancel of running turns and of parked prompts (up to 15 s each with the default
       AGENTA_RUNNER_HARNESS_CANCEL_SETTLE_MS of 10 s) and the sandbox teardown (up to 50 s), with
       10 s to spare. With Recreate the new pod starts only after the old one exits, so a wait
       would leave the install without a runner: the default is 0.
       agenta.validateRunnerShutdownWait refuses an explicit value above grace minus 100. */ -}}
{{- define "agenta.agentRunner.shutdownWaitSeconds" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- if not (kindIs "invalid" $runner.shutdownWaitSeconds) -}}
{{- $runner.shutdownWaitSeconds -}}
{{- else if eq (include "agenta.agentRunner.recreates" .) "true" -}}
0
{{- else -}}
{{- max 0 (sub (int (include "agenta.agentRunner.terminationGracePeriodSeconds" .)) 100) -}}
{{- end -}}
{{- end }}
{{- define "agenta.supertokens.port" -}}{{ default 3567 (default dict (include "agenta.values" . | fromYaml).supertokens).port }}{{- end }}
{{- define "agenta.redisVolatile.port" -}}{{ default 6379 (default dict .Values.redisVolatile).port }}{{- end }}
{{- define "agenta.redisDurable.port" -}}{{ default 6381 (default dict .Values.redisDurable).port }}{{- end }}

{{/* ================================================================
   Image pull policies (default IfNotPresent).
   ================================================================ */}}
{{- define "agenta.api.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict .Values.api).image).pullPolicy }}{{- end }}
{{- define "agenta.webMobile.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict .Values.webMobile).image).pullPolicy }}{{- end }}
{{- define "agenta.services.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict .Values.services).image).pullPolicy }}{{- end }}
{{- define "agenta.agentRunner.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict .Values.agentRunner).image).pullPolicy }}{{- end }}
{{- define "agenta.supertokens.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict (include "agenta.values" . | fromYaml).supertokens).image).pullPolicy }}{{- end }}
{{- define "agenta.redisVolatile.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict .Values.redisVolatile).image).pullPolicy }}{{- end }}
{{- define "agenta.redisDurable.pullPolicy" -}}{{ default "IfNotPresent" (default dict (default dict .Values.redisDurable).image).pullPolicy }}{{- end }}

{{/* ================================================================
   Canonical values reader. Helpers/templates that touch renamed
   paths (`agenta.*`, `posthog.*`, `postgres.*`, `supertokens.apiKey`,
   `sendgrid.*`, `composio.*`, `cloudflare.*`) bind
   a local at the top of the helper:

       {{- $values := include "agenta.values" . | fromYaml -}}

   and read from `$values.X` instead of `.Values.X`. Per-component
   infra keys (`api.*`, `web.*`, `services.*`, `redisVolatile.*`,
   `redisDurable.*`, `ingress.*`, `workerX.*`, `cron.*`, `alembic.*`,
   `postgresql.*`, `identity.*`, `llm.*`, `secrets.*`, `global.*`)
   never had legacy forms and stay on direct `.Values.X` reads.

   `agenta.values` delegates to `agenta.deprecated` (in _compatibility.tpl)
   which folds pre-v0.100.3 keys into canonical positions. To remove
   compat: delete _compatibility.tpl and change the body below to
   `{{- .Values | toYaml -}}`.
   ================================================================ */}}
{{- define "agenta.values" -}}
{{- include "agenta.deprecated" . -}}
{{- end }}

{{/* "true" when agenta.sandboxRequired is on, else empty. */}}
{{- define "agenta.sandboxRequired" -}}
{{- $agenta := default dict (include "agenta.values" . | fromYaml).agenta -}}
{{- if eq (toString $agenta.sandboxRequired) "true" -}}true{{- end -}}
{{- end -}}

{{/* The value of AGENTA_UNSANDBOXED_CODE_ALLOWED: "false" when agenta.sandboxRequired is on,
   else agenta.unsandboxedCodeAllowed when it is set, else empty (the code default then applies:
   allowed). One definition for the common env and the runner, so every container reads the
   same. */}}
{{- define "agenta.unsandboxedCodeAllowed" -}}
{{- $agenta := default dict (include "agenta.values" . | fromYaml).agenta -}}
{{- if include "agenta.sandboxRequired" . -}}
false
{{- else if and (hasKey $agenta "unsandboxedCodeAllowed") (not (kindIs "invalid" $agenta.unsandboxedCodeAllowed)) -}}
{{- if eq (toString $agenta.unsandboxedCodeAllowed) "true" -}}true{{- else -}}false{{- end -}}
{{- end -}}
{{- end -}}

{{/* The value of AGENTA_INSECURE_EGRESS_ALLOWED, or empty when no key sets it (the code
   default then applies: the outbound address guard is on). The canonical
   agenta.insecureEgressAllowed wins; the deprecated agenta.webhooks.allowInsecure and
   agenta.services.hook.allowInsecure keys still work, so values files that predate the rename
   keep working. One definition for the common env and the runner, so both read the same. */}}
{{- define "agenta.insecureEgressAllowed" -}}
{{- $agenta := default dict (include "agenta.values" . | fromYaml).agenta -}}
{{- $webhooksCfg := default dict $agenta.webhooks -}}
{{- $svcHook := default dict (default dict $agenta.services).hook -}}
{{- if hasKey $agenta "insecureEgressAllowed" -}}
{{- $agenta.insecureEgressAllowed | toString -}}
{{- else if hasKey $webhooksCfg "allowInsecure" -}}
{{- $webhooksCfg.allowInsecure | toString -}}
{{- else if hasKey $svcHook "allowInsecure" -}}
{{- $svcHook.allowInsecure | toString -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Secret name — either user-provided or chart-managed
   ================================================================ */}}
{{- define "agenta.secretName" -}}
{{- $secrets := default dict .Values.secrets -}}
{{- if $secrets.existingSecret }}
{{- $secrets.existingSecret }}
{{- else }}
{{- include "agenta.fullname" . }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL auth secret name.
   The default in values.yaml is a Go template expression
   (e.g. '{{ printf "%s-pgauth" .Release.Name }}') which the
   Bitnami subchart evaluates via tpl().  We use tpl() here too
   so both sides always resolve to the same name.  Plain strings
   (e.g. "my-secret") pass through tpl() unchanged.
   ================================================================ */}}
{{- define "agenta.pgauthSecretName" -}}
{{- $global := default dict .Values.global -}}
{{- $pg := default dict $global.postgresql -}}
{{- $auth := default dict $pg.auth -}}
{{- $existing := default (printf "%s-pgauth" .Release.Name) $auth.existingSecret -}}
{{- tpl $existing . }}
{{- end }}

{{/* ================================================================
   Does the release create the ServiceAccount?

   `default true $sa.create` would treat an explicit
   `serviceAccount.create: false` as unset and still say true. Use
   hasKey, so an explicit false is honored and true applies only when
   the key is omitted.

   serviceaccount.yaml, agenta.serviceAccountName and the migration Job
   all read this one helper, so they cannot disagree about who owns the
   ServiceAccount. A disagreement would point pods at a name the chart
   never created.
   ================================================================ */}}
{{- define "agenta.serviceAccount.create" -}}
{{- $sa := default dict .Values.serviceAccount -}}
{{- if hasKey $sa "create" -}}{{- $sa.create -}}{{- else }}true{{- end }}
{{- end }}

{{/* ================================================================
   ServiceAccount name
   ================================================================ */}}
{{- define "agenta.serviceAccountName" -}}
{{- $sa := default dict .Values.serviceAccount -}}
{{- if eq (include "agenta.serviceAccount.create" .) "true" }}
{{- default (include "agenta.fullname" .) $sa.name }}
{{- else }}
{{- default "default" $sa.name }}
{{- end }}
{{- end }}

{{/* "true" when each workload runs as its own ServiceAccount, else empty. */}}
{{- define "agenta.serviceAccount.perWorkload" -}}
{{- if eq (toString (default dict .Values.serviceAccount).perWorkload) "true" -}}true{{- end -}}
{{- end -}}

{{/* ================================================================
   ServiceAccount name of one workload: the shared name, or with
   serviceAccount.perWorkload the shared name plus the component.

   Pass a dict with "ctx" (the root context) and "component" (the
   app.kubernetes.io/component label of the workload).
   ================================================================ */}}
{{- define "agenta.workloadServiceAccountName" -}}
{{- include "agenta.serviceAccountName" .ctx -}}
{{- if include "agenta.serviceAccount.perWorkload" .ctx -}}-{{ .component }}{{- end -}}
{{- end -}}

{{/* ================================================================
   The workloads that serviceAccount.perWorkload covers: the key under
   serviceAccount.workloads, and the component label.
   ================================================================ */}}
{{- define "agenta.serviceAccount.workloads" -}}
agentRunner: runner
alembic: alembic
api: api
cron: cron
redisDurable: redis-durable
redisVolatile: redis-volatile
seaweedfs: seaweedfs
services: services
supertokens: supertokens
webMobile: web-mobile
workerQueues: worker-queues
workerStreams: worker-streams
{{- end -}}

{{/* ================================================================
   Agenta edition
   ================================================================ */}}
{{- define "agenta.edition" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- default "oss" $agenta.license -}}
{{- end }}

{{/* ================================================================
   API image (shared by api, workers, cron, alembic)
   ================================================================ */}}
{{- define "agenta.apiImageRepository" -}}
{{- $img := default dict (default dict .Values.api).image -}}
{{- default "ghcr.io/agenta-ai/agenta-api" $img.repository -}}
{{- end }}

{{- define "agenta.apiImage" -}}
{{- $img := default dict (default dict .Values.api).image -}}
{{ include "agenta.apiImageRepository" . }}:{{ $img.tag | default .Chart.AppVersion }}
{{- end }}

{{- define "agenta.webMobileImageRepository" -}}
{{- $img := default dict (default dict .Values.webMobile).image -}}
{{- default "ghcr.io/agenta-ai/agenta-web-mobile" $img.repository -}}
{{- end }}

{{- define "agenta.webMobileImage" -}}
{{- $img := default dict (default dict .Values.webMobile).image -}}
{{ include "agenta.webMobileImageRepository" . }}:{{ $img.tag | default .Chart.AppVersion }}
{{- end }}

{{- define "agenta.servicesImageRepository" -}}
{{- $img := default dict (default dict .Values.services).image -}}
{{- default "ghcr.io/agenta-ai/agenta-services" $img.repository -}}
{{- end }}

{{- define "agenta.servicesImage" -}}
{{- $img := default dict (default dict .Values.services).image -}}
{{ include "agenta.servicesImageRepository" . }}:{{ $img.tag | default .Chart.AppVersion }}
{{- end }}

{{- define "agenta.agentRunnerImageRepository" -}}
{{- $img := default dict (default dict .Values.agentRunner).image -}}
{{- if $img.repository -}}
{{- $img.repository -}}
{{- else -}}
ghcr.io/agenta-ai/agenta-runner
{{- end -}}
{{- end }}

{{- define "agenta.agentRunnerImage" -}}
{{- $img := default dict (default dict .Values.agentRunner).image -}}
{{ include "agenta.agentRunnerImageRepository" . }}:{{ $img.tag | default .Chart.AppVersion }}
{{- end }}

{{- define "agenta.agentRunner.serviceName" -}}
{{ include "agenta.fullname" . }}-runner
{{- end }}

{{- define "agenta.agentRunner.url" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- if $runner.externalUrl -}}
{{- $runner.externalUrl -}}
{{- else if eq (include "agenta.agentRunner.enabled" .) "true" -}}
http://{{ include "agenta.agentRunner.serviceName" . }}:{{ include "agenta.agentRunner.port" . }}
{{- end -}}
{{- end }}

{{- define "agenta.agentRunner.servicesEnv" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- $auth := default dict $runner.auth -}}
{{- $url := include "agenta.agentRunner.url" . -}}
{{- if $url }}
- name: AGENTA_RUNNER_INTERNAL_URL
  value: {{ $url | quote }}
- name: AGENTA_RUNNER_TOKEN
  valueFrom:
    secretKeyRef:
      {{- if $auth.tokenSecretRef }}
      name: {{ $auth.tokenSecretRef.name | quote }}
      key: {{ $auth.tokenSecretRef.key | quote }}
      {{- else }}
      name: {{ include "agenta.secretName" . | quote }}
      key: AGENTA_RUNNER_TOKEN
      {{- end }}
{{- end }}
{{- end }}

{{/* ================================================================
   The runner's env entries that read a Secret. runner-deployment.yaml
   passes them through agenta.secretAccess.filter.
   ================================================================ */}}
{{- define "agenta.daytonaEnabled" -}}
{{- $providers := default dict (default dict .Values.agentRunner).providers -}}
{{- $required := false -}}
{{- range append (default list $providers.enabled) (default "local" $providers.default) -}}
  {{- if has (lower (trim .)) (list "daytona" "inprocess") -}}
    {{- $required = true -}}
  {{- end -}}
{{- end -}}
{{- $required -}}
{{- end }}

{{- define "agenta.agentRunner.secretEnv" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- $daytona := default dict (default dict $runner.providers).daytona -}}
{{- $auth := default dict $runner.auth -}}
{{- if $daytona.apiKeySecretRef }}
- name: AGENTA_RUNNER_DAYTONA_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $daytona.apiKeySecretRef.name | quote }}
      key: {{ $daytona.apiKeySecretRef.key | quote }}
      optional: {{ ne (include "agenta.daytonaEnabled" .) "true" }}
{{- end }}
{{- /* Shared runner protocol credential (interface.md section 2): the runner verifies it
       and Services sends the same value (see agentRunner.servicesEnv). REQUIRED — the
       runner refuses to boot without it, so it is never `optional`, and
       secretAccess.keys.agentRunner must list AGENTA_RUNNER_TOKEN when it comes from the
       platform Secret. An explicit `auth.tokenSecretRef` overrides the platform Secret for
       operators who keep the runner credential in their own vault. Note this mounts a
       SINGLE key, not the whole Secret: the runner's env must stay narrow, because a
       local harness shares its container and can read /proc (tests/test_runner_secret_absence.py).
       The fallback goes through `agenta.secretName`, not `agenta.fullname`, so a
       `secrets.existingSecret` install reads the operator's own Secret. The chart does
       not create its own Secret in that case, so a hardcoded name would never resolve
       and the runner would crash-loop (tests/test_existing_secret.py). */}}
- name: AGENTA_RUNNER_TOKEN
  valueFrom:
    secretKeyRef:
      {{- if $auth.tokenSecretRef }}
      name: {{ $auth.tokenSecretRef.name | quote }}
      key: {{ $auth.tokenSecretRef.key | quote }}
      {{- else }}
      name: {{ include "agenta.secretName" . | quote }}
      key: AGENTA_RUNNER_TOKEN
      {{- end }}
{{- end }}
{{/* ================================================================
   The SuperTokens core's env entries that read the platform Secret or
   carry the database password. supertokens-deployment.yaml passes them
   through agenta.secretAccess.filter.
   ================================================================ */}}
{{- define "agenta.supertokens.secretEnv" -}}
{{- if contains "$(POSTGRES_PASSWORD)" (include "agenta.postgresUriSupertokens" .) }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: POSTGRES_PASSWORD
{{- end }}
- name: POSTGRESQL_CONNECTION_URI
  value: {{ include "agenta.postgresUriSupertokens" . | quote }}
- name: API_KEYS
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: SUPERTOKENS_API_KEY
{{- end }}

{{/* ================================================================
   Supertokens image (default repo and tag).
   ================================================================ */}}
{{- define "agenta.supertokensImage" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $img := default dict (default dict $values.supertokens).image -}}
{{- $repo := default "registry.supertokens.io/supertokens/supertokens-postgresql" $img.repository -}}
{{- $tag := default "11" $img.tag -}}
{{ $repo }}:{{ $tag }}
{{- end }}

{{/* ================================================================
   Redis images (default repo and tag).
   ================================================================ */}}
{{- define "agenta.redisVolatileImage" -}}
{{- $img := default dict (default dict .Values.redisVolatile).image -}}
{{- $repo := default "redis" $img.repository -}}
{{- $tag := default "8" $img.tag -}}
{{ $repo }}:{{ $tag }}
{{- end }}

{{- define "agenta.redisDurableImage" -}}
{{- $img := default dict (default dict .Values.redisDurable).image -}}
{{- $repo := default "redis" $img.repository -}}
{{- $tag := default "8" $img.tag -}}
{{ $repo }}:{{ $tag }}
{{- end }}

{{/* ================================================================
   Redis defaults (maxmemory, eviction policy).
   ================================================================ */}}
{{/* The dataset ceiling, which must stay BELOW the container memory limit:
     redis needs room on top of its data for client buffers, replication
     buffers and an append-only-file rewrite. The old default of 512mb
     equalled the limit the production values set, so a full dataset left
     nothing for that work and the kernel could kill the container. */}}
{{- define "agenta.redisVolatile.maxmemory" -}}{{ default "384mb" (default dict .Values.redisVolatile).maxmemory }}{{- end }}
{{- define "agenta.redisVolatile.maxmemoryPolicy" -}}{{ default "volatile-lru" (default dict .Values.redisVolatile).maxmemoryPolicy }}{{- end }}
{{/* The dataset ceiling, which must stay BELOW the container memory limit:
     redis needs room on top of its data for client buffers, replication
     buffers and an append-only-file rewrite. The old default of 512mb
     equalled the limit the production values set, so a full dataset left
     nothing for that work and the kernel could kill the container. */}}
{{- define "agenta.redisDurable.maxmemory" -}}{{ default "384mb" (default dict .Values.redisDurable).maxmemory }}{{- end }}
{{- define "agenta.redisDurable.maxmemoryPolicy" -}}{{ default "noeviction" (default dict .Values.redisDurable).maxmemoryPolicy }}{{- end }}
{{/* Bytes of corrupt AOF tail redis may auto-truncate at load instead of refusing to start. */}}
{{- define "agenta.redisDurable.aofLoadCorruptTailMaxSize" -}}{{ default 1048576 (default dict .Values.redisDurable).aofLoadCorruptTailMaxSize }}{{- end }}

{{/* ================================================================
   Alembic job defaults.
   ================================================================ */}}
{{- /* Which Helm hook phase the migration Job runs in. "post" (the default) keeps the
       behavior the chart always had, which the bundled PostgreSQL StatefulSet needs. "pre"
       runs the migrations before the app pods start, which is what an external database
       wants. See alembic-job.yaml. */ -}}
{{- define "agenta.alembic.hookPhase" -}}{{ default "post" (default dict .Values.alembic).hookPhase }}{{- end }}
{{- /* One hour. A data migration on a large instance takes minutes: adopting 41,006
       organizations took 569 s of a 601 s run. Kubernetes stops the Job at the deadline
       and the upgrade fails, so the default leaves room. */ -}}
{{- define "agenta.alembic.activeDeadlineSeconds" -}}{{ default 3600 (default dict .Values.alembic).activeDeadlineSeconds }}{{- end }}
{{- define "agenta.alembic.backoffLimit" -}}{{ default 3 (default dict .Values.alembic).backoffLimit }}{{- end }}
{{- define "agenta.alembic.ttlSecondsAfterFinished" -}}{{ default 300 (default dict .Values.alembic).ttlSecondsAfterFinished }}{{- end }}

{{/* ================================================================
   Ingress defaults.
   ================================================================ */}}
{{- /* Default "traefik", but an explicit empty string means "render no ingressClassName".
       hasKey, not `default`, because `default` would turn "" back into "traefik".
       Some controllers ignore the field: GKE reacts only to the legacy
       kubernetes.io/ingress.class annotation, and an Ingress carrying a className it does
       not own gets no controller events at all. Setting className: "" lets the operator
       route by annotation alone. */ -}}
{{- define "agenta.ingress.className" -}}
{{- $ingress := default dict .Values.ingress -}}
{{- if hasKey $ingress "className" }}{{ $ingress.className }}{{ else }}traefik{{ end }}
{{- end }}
{{- define "agenta.ingress.host" -}}{{ default "agenta.local" (default dict .Values.ingress).host }}{{- end }}
{{- define "agenta.ingress.paths.api.path" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $api := default dict $paths.api -}}
{{- default "/api" $api.path -}}
{{- end }}
{{- define "agenta.ingress.paths.api.pathType" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $api := default dict $paths.api -}}
{{- default "Prefix" $api.pathType -}}
{{- end }}
{{- define "agenta.ingress.paths.services.path" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $svc := default dict $paths.services -}}
{{- default "/services" $svc.path -}}
{{- end }}
{{- define "agenta.ingress.paths.services.pathType" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $svc := default dict $paths.services -}}
{{- default "Prefix" $svc.pathType -}}
{{- end }}
{{- /* The mobile image is built with basePath /m, so the path must stay /m unless the image
       is rebuilt. pathType is still worth overriding: a managed ingress (GKE) may need
       ImplementationSpecific. */ -}}
{{- define "agenta.ingress.paths.webMobile.path" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $m := default dict $paths.webMobile -}}
{{- default "/m" $m.path -}}
{{- end }}
{{- define "agenta.ingress.paths.webMobile.pathType" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $m := default dict $paths.webMobile -}}
{{- default "Prefix" $m.pathType -}}
{{- end }}
{{- define "agenta.ingress.paths.web.path" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $w := default dict $paths.web -}}
{{- default "/" $w.path -}}
{{- end }}
{{- define "agenta.ingress.paths.web.pathType" -}}
{{- $paths := default dict (default dict .Values.ingress).paths -}}
{{- $w := default dict $paths.web -}}
{{- default "Prefix" $w.pathType -}}
{{- end }}

{{/* ================================================================
   One extra ingress path item, shared by ingress.extraPaths and by
   ingress.extraHosts[].paths. The caller passes the item itself, not
   the root context, so this helper must not use `.Values`.

   servicePort accepts a number (rendered as port.number) or a string
   (rendered as port.name), which is what the Ingress spec allows.
   ================================================================ */}}
{{- define "agenta.ingress.extraPath" -}}
- path: {{ .path }}
  pathType: {{ default "Prefix" .pathType }}
  backend:
    service:
      name: {{ .serviceName | quote }}
      port:
        {{- if kindIs "string" .servicePort }}
        name: {{ .servicePort | quote }}
        {{- else }}
        number: {{ .servicePort | int }}
        {{- end }}
{{- end }}

{{/* ================================================================
   Postgresql section defaults (Bitnami subchart wiring).
   ================================================================ */}}
{{- define "agenta.postgresql.authUsername" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $auth := default dict $pg.auth -}}
{{- default "agenta" $auth.username -}}
{{- end }}

{{/* ================================================================
   Edition-specific paths and database names
   ================================================================ */}}

{{- define "agenta.postgresDbCore" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $dbs := default dict $pg.databases -}}
{{- if $dbs.core -}}
{{- $dbs.core -}}
{{- else if eq (include "agenta.edition" .) "ee" -}}
agenta_ee_core
{{- else -}}
agenta_oss_core
{{- end -}}
{{- end }}

{{- define "agenta.postgresDbTracing" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $dbs := default dict $pg.databases -}}
{{- if $dbs.tracing -}}
{{- $dbs.tracing -}}
{{- else if eq (include "agenta.edition" .) "ee" -}}
agenta_ee_tracing
{{- else -}}
agenta_oss_tracing
{{- end -}}
{{- end }}

{{- define "agenta.postgresDbSupertokens" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $dbs := default dict $pg.databases -}}
{{- if $dbs.supertokens -}}
{{- $dbs.supertokens -}}
{{- else if eq (include "agenta.edition" .) "ee" -}}
agenta_ee_supertokens
{{- else -}}
agenta_oss_supertokens
{{- end -}}
{{- end }}

{{/* ================================================================
   imagePullSecrets
   ================================================================ */}}
{{- define "agenta.imagePullSecrets" -}}
{{- $global := default dict .Values.global -}}
{{- with $global.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL host
   ================================================================ */}}
{{- define "agenta.postgresHost" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $ext := default dict $pg.external -}}
{{- if eq (include "agenta.postgresql.enabled" .) "true" }}
{{- printf "%s-postgresql" .Release.Name }}
{{- else }}
{{- required "postgresql.external.host is required when postgresql.enabled=false" $ext.host }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL port
   ================================================================ */}}
{{- define "agenta.postgresPort" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $ext := default dict $pg.external -}}
{{- if eq (include "agenta.postgresql.enabled" .) "true" }}
{{- 5432 }}
{{- else }}
{{- $ext.port | default 5432 }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL username
   ================================================================ */}}
{{- define "agenta.postgresUsername" -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $auth := default dict $pg.auth -}}
{{- $ext := default dict $pg.external -}}
{{- if eq (include "agenta.postgresql.enabled" .) "true" }}
{{- default "agenta" $auth.username }}
{{- else }}
{{- $ext.username | default "agenta" }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL URI — Core (asyncpg)
   Uses $(POSTGRES_PASSWORD) for K8s env var substitution at runtime
   ================================================================ */}}
{{- define "agenta.postgresUriCore" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $ext := default dict $pg.external -}}
{{- $top := default dict $values.postgres -}}
{{- /* Override URIs are only honored when bundled PG is OFF.
       With bundled PG enabled, the in-cluster service URI always wins
       so a stale postgres.uriCore in values can't silently redirect
       traffic away from the StatefulSet we just deployed. */ -}}
{{- if and (ne (include "agenta.postgresql.enabled" .) "true") $ext.uriCore }}
{{- $ext.uriCore }}
{{- else if and (ne (include "agenta.postgresql.enabled" .) "true") $top.uriCore }}
{{- $top.uriCore }}
{{- else }}
{{- $base := printf "postgresql+asyncpg://%s:$(POSTGRES_PASSWORD)@%s:%s/%s" (include "agenta.postgresUsername" .) (include "agenta.postgresHost" .) (include "agenta.postgresPort" . | toString) (include "agenta.postgresDbCore" .) }}
{{- if and (ne (include "agenta.postgresql.enabled" .) "true") $ext.sslmode }}
{{- printf "%s?ssl=%s" $base $ext.sslmode }}
{{- else }}
{{- $base }}
{{- end }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL URI — Tracing (asyncpg)
   ================================================================ */}}
{{- define "agenta.postgresUriTracing" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $ext := default dict $pg.external -}}
{{- $top := default dict $values.postgres -}}
{{- /* Override URIs honored only when bundled PG is OFF (see uriCore). */ -}}
{{- if and (ne (include "agenta.postgresql.enabled" .) "true") $ext.uriTracing }}
{{- $ext.uriTracing }}
{{- else if and (ne (include "agenta.postgresql.enabled" .) "true") $top.uriTracing }}
{{- $top.uriTracing }}
{{- else }}
{{- $base := printf "postgresql+asyncpg://%s:$(POSTGRES_PASSWORD)@%s:%s/%s" (include "agenta.postgresUsername" .) (include "agenta.postgresHost" .) (include "agenta.postgresPort" . | toString) (include "agenta.postgresDbTracing" .) }}
{{- if and (ne (include "agenta.postgresql.enabled" .) "true") $ext.sslmode }}
{{- printf "%s?ssl=%s" $base $ext.sslmode }}
{{- else }}
{{- $base }}
{{- end }}
{{- end }}
{{- end }}

{{/* ================================================================
   PostgreSQL URI — SuperTokens (sync driver, no +asyncpg)
   ================================================================ */}}
{{- define "agenta.postgresUriSupertokens" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $pg := default dict .Values.postgresql -}}
{{- $ext := default dict $pg.external -}}
{{- $top := default dict $values.postgres -}}
{{- /* Override URIs honored only when bundled PG is OFF (see uriCore). */ -}}
{{- if and (ne (include "agenta.postgresql.enabled" .) "true") $ext.uriSupertokens }}
{{- $ext.uriSupertokens }}
{{- else if and (ne (include "agenta.postgresql.enabled" .) "true") $top.uriSupertokens }}
{{- $top.uriSupertokens }}
{{- else }}
{{- $base := printf "postgresql://%s:$(POSTGRES_PASSWORD)@%s:%s/%s" (include "agenta.postgresUsername" .) (include "agenta.postgresHost" .) (include "agenta.postgresPort" . | toString) (include "agenta.postgresDbSupertokens" .) }}
{{- if and (ne (include "agenta.postgresql.enabled" .) "true") $ext.sslmode }}
{{- printf "%s?sslmode=%s" $base $ext.sslmode }}
{{- else }}
{{- $base }}
{{- end }}
{{- end }}
{{- end }}

{{/* ================================================================
   Redis Volatile URI
   Includes password via $(REDIS_VOLATILE_PASSWORD) when set.
   ================================================================ */}}
{{- define "agenta.redisVolatileUri" -}}
{{- $rv := default dict .Values.redisVolatile -}}
{{- $ext := default dict $rv.external -}}
{{- $port := include "agenta.redisVolatile.port" . | int -}}
{{- $topRedis := default dict .Values.redis -}}
{{- if eq (include "agenta.redisVolatile.enabled" .) "true" }}
{{- if $rv.password }}
{{- printf "redis://:$(REDIS_VOLATILE_PASSWORD)@%s-redis-volatile:%d/0" (include "agenta.fullname" .) $port }}
{{- else }}
{{- printf "redis://%s-redis-volatile:%d/0" (include "agenta.fullname" .) $port }}
{{- end }}
{{- else if $ext.uri }}
{{- $ext.uri }}
{{- else if $topRedis.uriVolatile }}
{{- $topRedis.uriVolatile }}
{{- else if $topRedis.uri }}
{{- $topRedis.uri }}
{{- else }}
{{- required "redisVolatile.external.uri or redis.uriVolatile is required when redisVolatile.enabled=false" $ext.uri }}
{{- end }}
{{- end }}

{{/* ================================================================
   Redis Durable URI
   Includes password via $(REDIS_DURABLE_PASSWORD) when set.
   ================================================================ */}}
{{- define "agenta.redisDurableUri" -}}
{{- $rd := default dict .Values.redisDurable -}}
{{- $ext := default dict $rd.external -}}
{{- $port := include "agenta.redisDurable.port" . | int -}}
{{- $topRedis := default dict .Values.redis -}}
{{- if eq (include "agenta.redisDurable.enabled" .) "true" }}
{{- if $rd.password }}
{{- printf "redis://:$(REDIS_DURABLE_PASSWORD)@%s-redis-durable:%d/0" (include "agenta.fullname" .) $port }}
{{- else }}
{{- printf "redis://%s-redis-durable:%d/0" (include "agenta.fullname" .) $port }}
{{- end }}
{{- else if $ext.uri }}
{{- $ext.uri }}
{{- else if $topRedis.uriDurable }}
{{- $topRedis.uriDurable }}
{{- else if $topRedis.uri }}
{{- $topRedis.uri }}
{{- else }}
{{- required "redisDurable.external.uri or redis.uriDurable (or legacy redis.uri) is required when redisDurable.enabled=false" $ext.uri }}
{{- end }}
{{- end }}

{{/* ================================================================
   Worker and cron liveness, from a heartbeat file

   cron and the two workers each run their process as PID 1, so the container
   lifecycle already restarts a process that exits. What nothing caught was a
   process that is alive and no longer making progress: the probes that used to
   be here ran `pgrep` against that same PID 1, and `pgrep` is not in the image
   (agenta#7334).

   So the application records the time on every turn of its loop, and the probe
   fails when that file goes stale. One value decides both the path the
   application writes and the path the probe reads, so they cannot disagree.

   What each workload proves is NOT the same:
     * workerStreams writes once per loop turn, so a wedged loop is caught.
     * workerQueues hands its loop to taskiq, so a sibling task writes on an
       interval. That catches a blocked event loop, not a receiver that polls
       and consumes nothing.
     * cron writes from a crontab entry, so it proves schedules still fire,
       which is the cron failure that matters.

   `heartbeat.enabled: false` removes the variable and the probes together.
   ================================================================ */}}
{{- define "agenta.heartbeat.enabled" -}}
{{- $v := (default dict .Values.heartbeat).enabled -}}
{{- if kindIs "invalid" $v }}true{{- else }}{{- $v -}}{{- end }}
{{- end }}

{{- define "agenta.heartbeat.path" -}}
{{- $hb := default dict .Values.heartbeat -}}
{{- default "/tmp/agenta-heartbeat" $hb.path }}
{{- end }}

{{- define "agenta.heartbeat.staleSeconds" -}}
{{- $hb := default dict .Values.heartbeat -}}
{{- default 120 $hb.staleSeconds }}
{{- end }}

{{- /* The env var the application and the crontab both read. Empty means off,
       and then nothing writes and nothing probes. */ -}}
{{- define "agenta.heartbeatEnv" -}}
{{- if eq (include "agenta.heartbeat.enabled" .) "true" }}
- name: AGENTA_HEARTBEAT_FILE
  value: {{ include "agenta.heartbeat.path" . | quote }}
{{- end }}
{{- end }}

{{- /* The probe.

       It reads EVERY file in the directory and fails on the oldest, because each
       loop writes its own. worker-streams gathers several consumer loops in one
       process, and a single shared file let a healthy loop keep the probe passing
       while another was stalled.

       An empty directory fails too. A workload that writes nothing has nothing to
       prove, and treating "no files" as healthy would make the probe decorative.

       `-s` rather than `-f`, so a zero-byte file fails instead of being read as a
       nonsense age. The path is quoted throughout, because a configured path may
       contain a space and `test` and `cat` would otherwise receive split
       arguments and restart healthy pods. */ -}}
{{- define "agenta.heartbeatProbe" -}}
{{- if eq (include "agenta.heartbeat.enabled" .) "true" }}
{{- $p := include "agenta.heartbeat.path" . -}}
{{- $stale := include "agenta.heartbeat.staleSeconds" . | int -}}
exec:
  command:
    - sh
    - -c
    - |
      d={{ $p | quote }}; now=$(date +%s); n=0
      for f in "$d"/*; do
        [ -e "$f" ] || continue
        [ -s "$f" ] || exit 1
        [ $(( now - $(cat "$f") )) -lt {{ $stale }} ] || exit 1
        n=$((n+1))
      done
      [ "$n" -gt 0 ]
initialDelaySeconds: {{ $stale }}
periodSeconds: 30
timeoutSeconds: 5
failureThreshold: 3
{{- end }}
{{- end }}

{{/* ================================================================
   Redis Durable CA certificate (external instance over TLS)

   A managed Redis service (Cloud Memorystore, ElastiCache, Azure Cache)
   presents a certificate signed by its own authority, not by a public root.
   `rediss://` then fails with CERTIFICATE_VERIFY_FAILED until the client is
   given that authority. These helpers mount it as a file so the connection
   string can point at it with `?ssl_ca_certs=`, which is the redis-py query
   parameter, instead of turning verification off.

   Set `redisDurable.external.caCert` to the PEM, or to the string
   "from-existing-secret" when `secrets.existingSecret` supplies the key
   REDIS_DURABLE_CA_CERT itself.
   ================================================================ */}}
{{- define "agenta.redisDurable.caPath" -}}/etc/agenta/redis-durable/ca.pem{{- end }}

{{- define "agenta.redisDurable.caEnabled" -}}
{{- $rd := default dict .Values.redisDurable -}}
{{- $ext := default dict $rd.external -}}
{{- if and (ne (include "agenta.redisDurable.enabled" .) "true") $ext.caCert }}true{{- else }}false{{- end }}
{{- end }}

{{- define "agenta.redisDurableCaVolume" -}}
{{- if eq (include "agenta.redisDurable.caEnabled" .) "true" }}
- name: redis-durable-ca
  secret:
    secretName: {{ include "agenta.secretName" . }}
    items:
      - key: REDIS_DURABLE_CA_CERT
        path: ca.pem
{{- end }}
{{- end }}

{{- define "agenta.redisDurableCaVolumeMount" -}}
{{- if eq (include "agenta.redisDurable.caEnabled" .) "true" }}
- name: redis-durable-ca
  mountPath: {{ include "agenta.redisDurable.caPath" . | dir }}
  readOnly: true
{{- end }}
{{- end }}

{{/* ================================================================
   SuperTokens connection URI
   ================================================================ */}}
{{- define "agenta.supertokensUri" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $st := default dict $values.supertokens -}}
{{- $ext := default dict $st.external -}}
{{- if eq (include "agenta.supertokens.enabled" .) "true" }}
{{- printf "http://%s-supertokens:%d" (include "agenta.fullname" .) (include "agenta.supertokens.port" . | int) }}
{{- else if $st.uriCore }}
{{- $st.uriCore }}
{{- else if $ext.uri }}
{{- $ext.uri }}
{{- else }}
{{- required "supertokens.external.uri or supertokens.uriCore is required when supertokens.enabled=false" $ext.uri }}
{{- end }}
{{- end }}

{{/* ================================================================
   Public URLs — derived from ingress.host when ingress is enabled.

   Resolution order (per URL):
     1. agenta.webUrl / apiUrl / servicesUrl explicitly set in values.
     2. Derived from ingress.host (+ scheme from ingress.tls) when
        ingress.enabled is true.
     3. Empty string (caller is responsible — validatePublicUrls
        below fails the install rather than letting empty URLs reach
        the runtime, which would silently break OAuth redirects,
        email links, CORS, and absolute-URL builders).
   ================================================================ */}}
{{- define "agenta.ingressScheme" -}}
{{- $ingress := default dict .Values.ingress -}}
{{- if $ingress.tls }}https{{ else }}http{{ end }}
{{- end }}

{{- define "agenta.webUrlEffective" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- $ingress := default dict .Values.ingress -}}
{{- if $agenta.webUrl -}}
{{- $agenta.webUrl -}}
{{- else if and (eq (include "agenta.ingress.enabled" .) "true") $ingress.host -}}
{{- printf "%s://%s" (include "agenta.ingressScheme" .) $ingress.host -}}
{{- end -}}
{{- end }}

{{- define "agenta.apiUrlEffective" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- $ingress := default dict .Values.ingress -}}
{{- if $agenta.apiUrl -}}
{{- $agenta.apiUrl -}}
{{- else if and (eq (include "agenta.ingress.enabled" .) "true") $ingress.host -}}
{{- printf "%s://%s/api" (include "agenta.ingressScheme" .) $ingress.host -}}
{{- end -}}
{{- end }}

{{/* The address at which the pods of the release reach the API, for AGENTA_API_INTERNAL_URL.
   agenta.apiInternalUrl wins; without it, the API Service that this chart creates. Empty when
   the chart does not create the API: the pods then use the public address. */}}
{{- define "agenta.apiInternalUrlEffective" -}}
{{- $agenta := default dict (include "agenta.values" . | fromYaml).agenta -}}
{{- if $agenta.apiInternalUrl -}}
{{- $agenta.apiInternalUrl -}}
{{- else if eq (include "agenta.api.enabled" .) "true" -}}
{{- printf "http://%s-api:%s" (include "agenta.fullname" .) (include "agenta.api.port" .) -}}
{{- end -}}
{{- end }}

{{/* "true" when the operator sets the variable `name` in the `env` or the `extraEnv` of
   `component`, else empty. The chart then leaves out its own entry: a name that appears twice
   in one container stops a server-side apply. */}}
{{- define "agenta.operatorSetsEnv" -}}
{{- $settings := default dict (get (include "agenta.values" .ctx | fromYaml) .component) -}}
{{- $set := hasKey (default dict $settings.env) .name -}}
{{- $name := .name -}}
{{- range $settings.extraEnv -}}
  {{- if eq .name $name -}}
    {{- $set = true -}}
  {{- end -}}
{{- end -}}
{{- if $set -}}true{{- end -}}
{{- end }}

{{/* The env list `env` without the entries that the operator sets for `component` in `env` or
   `extraEnv`. The rule covers AGENTA_API_INTERNAL_URL. Other names keep the chart's entry, and
   the operator's entry comes after it. cron never gets AGENTA_API_INTERNAL_URL from the chart:
   it calls only the private port. */}}
{{- define "agenta.withoutOperatorEntries" -}}
{{- $kept := list -}}
{{- range $entry := (default list (.env | fromYamlArray)) -}}
{{- if not (and (eq (toString $entry.name) "AGENTA_API_INTERNAL_URL") (or (eq $.component "cron") (include "agenta.operatorSetsEnv" (dict "ctx" $.ctx "component" $.component "name" $entry.name)))) -}}
{{- $kept = append $kept $entry -}}
{{- end -}}
{{- end -}}
{{- if $kept -}}
{{ toYaml $kept }}
{{- end -}}
{{- end }}

{{/* The AGENTA_API_INTERNAL_URL entry, or nothing without an address. A pod renders it through
   agenta.secretAccess.filter, which leaves it out when the operator sets its own. */}}
{{- define "agenta.apiInternalUrlEnv" -}}
{{- with include "agenta.apiInternalUrlEffective" . }}
- name: AGENTA_API_INTERNAL_URL
  value: {{ . | quote }}
{{- end }}
{{- end }}

{{- define "agenta.servicesUrlEffective" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- $ingress := default dict .Values.ingress -}}
{{- if $agenta.servicesUrl -}}
{{- $agenta.servicesUrl -}}
{{- else if and (eq (include "agenta.ingress.enabled" .) "true") $ingress.host -}}
{{- printf "%s://%s/services" (include "agenta.ingressScheme" .) $ingress.host -}}
{{- end -}}
{{- end }}

{{/* Where the api and the workers dial the services container. Empty when the chart
     does not create the services Service and no value is set: the api then dials
     AGENTA_SERVICES_URL. */}}
{{- define "agenta.servicesInternalUrlEffective" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- if $agenta.servicesInternalUrl -}}
{{- $agenta.servicesInternalUrl -}}
{{- else if eq (include "agenta.services.enabled" .) "true" -}}
{{- printf "http://%s-services:%v" (include "agenta.fullname" .) (include "agenta.services.port" .) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   SMTP email delivery. Emitted only when smtp.host is set. The web pod
   gets only agenta.smtpWebEnv: its entrypoint needs host, port and sender
   to pick the sign-in form, never the login. The password comes from the
   Secret (optional, so an existingSecret may omit it).
   ================================================================ */}}
{{/* The Composio settings that only the API gets: with the organization key the API makes one
     Composio project for each organization. Not optional: when an existing Secret lacks the
     key, the API must not start with the shared project instead. */}}
{{- define "agenta.composioProjectsEnv" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $composio := default dict $values.composio -}}
{{- if $composio.orgApiKey }}
- name: COMPOSIO_ORG_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: COMPOSIO_ORG_API_KEY
{{- end }}
{{- if $composio.projectKeyAllowedIps }}
- name: COMPOSIO_PROJECT_KEY_ALLOWED_IPS
  value: {{ $composio.projectKeyAllowedIps | quote }}
{{- end }}
{{- end }}

{{- define "agenta.smtpWebEnv" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $smtp := default dict $values.smtp -}}
{{- if $smtp.host }}
- name: SMTP_HOST
  value: {{ $smtp.host | quote }}
- name: SMTP_PORT
  value: {{ $smtp.port | default 587 | quote }}
- name: SMTP_FROM_EMAIL
  value: {{ $smtp.fromEmail | default "" | quote }}
{{- end }}
{{- end }}

{{- define "agenta.smtpEnv" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $smtp := default dict $values.smtp -}}
{{- if $smtp.host }}
{{- include "agenta.smtpWebEnv" . }}
{{- if $smtp.username }}
- name: SMTP_USERNAME
  value: {{ $smtp.username | quote }}
{{- end }}
- name: SMTP_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: SMTP_PASSWORD
      optional: true
{{- if hasKey $smtp "useTls" }}
- name: SMTP_USE_TLS
  value: {{ $smtp.useTls | quote }}
{{- end }}
{{- if hasKey $smtp "useSsl" }}
- name: SMTP_USE_SSL
  value: {{ $smtp.useSsl | quote }}
{{- end }}
{{- if $smtp.timeout }}
- name: SMTP_TIMEOUT
  value: {{ $smtp.timeout | quote }}
{{- end }}
{{- end }}
{{- end }}

{{/* ================================================================
   Shared web env vars (public-facing / derived flags)
   ================================================================ */}}
{{- define "agenta.webOptionalEnv" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $posthog := default dict $values.posthog -}}
{{- $sendgrid := default dict $values.sendgrid -}}
{{- $composio := default dict $values.composio -}}
{{- $cf := default dict (default dict $values.cloudflare).turnstile -}}
{{- $access := default dict (default dict $values.agenta).access -}}
{{- $secrets := default dict .Values.secrets -}}
{{- /* The web entrypoint turns AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS into the browser's
       NEXT_PUBLIC_AGENTA_ENABLED_SANDBOX_PROVIDERS. Without it the web falls back to "local",
       new agents get sandbox.kind "local", and on a daytona-only install every send fails with
       "sandbox 'local' is not enabled on this deployment". Same registry as agenta.commonEnv. */}}
{{- $runnerProviders := default dict (default dict .Values.agentRunner).providers }}
- name: AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS
  value: {{ join "," (default (list "local") $runnerProviders.enabled) | quote }}
- name: AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER
  value: {{ default "local" $runnerProviders.default | quote }}
{{- if hasKey $access "emailDisabled" }}
- name: AGENTA_ACCESS_EMAIL_DISABLED
  value: {{ $access.emailDisabled | quote }}
{{- end }}
- name: POSTHOG_API_KEY
  value: {{ $posthog.apiKey | default "" | quote }}
{{- /* The web entrypoint turns CRISP_WEBSITE_ID into the browser's NEXT_PUBLIC_CRISP_WEBSITE_ID.
       commonEnv does not reach the web pods, so without it here the live chat never loads. */}}
{{- $crisp := default dict .Values.crisp }}
{{- if $crisp.websiteId }}
- name: CRISP_WEBSITE_ID
  value: {{ $crisp.websiteId | quote }}
{{- end }}
{{- with $secrets.oauth }}
{{- range $key, $val := . }}
- name: {{ $key }}
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" $ }}
      key: {{ $key }}
      optional: true
{{- end }}
{{- end }}
{{- if $sendgrid.apiKey }}
- name: SENDGRID_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: SENDGRID_API_KEY
      optional: true
{{- end }}
- name: SENDGRID_FROM_ADDRESS
  value: {{ $sendgrid.fromEmail | default $sendgrid.fromAddress | default "" | quote }}
{{- include "agenta.smtpWebEnv" . }}
{{- if $composio.apiKey }}
- name: COMPOSIO_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: COMPOSIO_API_KEY
      optional: true
{{- end }}
- name: CLOUDFLARE_TURNSTILE_SITE_KEY
  value: {{ $cf.siteKey | default "" | quote }}
{{- if $cf.secretKey }}
- name: CLOUDFLARE_TURNSTILE_SECRET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: CLOUDFLARE_TURNSTILE_SECRET_KEY
{{- end }}
{{- /* The web container reads AGENTA_MCP_GATEWAY_ENABLED itself: entrypoint.sh normalizes it
     and writes NEXT_PUBLIC_AGENTA_MCP_GATEWAY_ENABLED into the runtime env, which is what
     hides the MCP endpoints tab on a deployment whose API refuses every MCP gateway route.
     Without it here the browser bundle falls back to "on" and offers a tab that leads to a
     refusal. Same value as commonEnv renders for the API, from the same key, so the two
     cannot disagree. */}}
{{- $mcpGateway := default dict .Values.mcpGateway -}}
{{- if hasKey $mcpGateway "enabled" }}
- name: AGENTA_MCP_GATEWAY_ENABLED
  value: {{ $mcpGateway.enabled | quote }}
{{- end }}
{{- end }}

{{/* ================================================================
   Credential used only by the API and Services for trusted grant
   exchange. Keep it separate from commonEnv, which is also rendered
   into workers, cron, and alembic.
   ================================================================ */}}
{{- define "agenta.servicesInternalEnv" -}}
- name: AGENTA_SERVICES_INTERNAL_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_SERVICES_INTERNAL_KEY
{{- end }}

{{/* ================================================================
   The part of commonEnv that the services workload reads. It does not
   get the whole block: no admin or sign-in keys,
   no database, Redis or store credentials, no crypt key, no OAuth or
   email secrets. The LLM provider keys stay, from llm.* and from
   secrets.llmProviders. A name added to commonEnv that services needs
   must also be added here.

   Services sends its API address to the runner with each run, for tool callbacks and
   traces. So the default of AGENTA_API_INTERNAL_URL is left out when the operator names the
   runner, which may be outside the cluster, and when the operator sets another API address
   for the runner pod.
   ================================================================ */}}
{{- define "agenta.servicesCommonEnv" -}}
{{- $agenta := default dict (include "agenta.values" . | fromYaml).agenta -}}
{{- $runnerUsesDefault := and
  (eq (include "agenta.agentRunner.enabled" .) "true")
  (not (default dict .Values.agentRunner).externalUrl)
  (not (include "agenta.operatorSetsEnv" (dict "ctx" . "component" "services" "name" "AGENTA_RUNNER_INTERNAL_URL")))
  (not (include "agenta.operatorSetsEnv" (dict "ctx" . "component" "agentRunner" "name" "AGENTA_API_INTERNAL_URL")))
-}}
{{- $allowed := list
  "AGENTA_LICENSE"
  "AGENTA_API_URL"
  "AGENTA_API_INTERNAL_URL"
  "AGENTA_INSECURE_EGRESS_ALLOWED"
  "AGENTA_SERVICES_CODE_SANDBOX_RUNNER"
  "AGENTA_UNSANDBOXED_CODE_ALLOWED"
  "AGENTA_SERVICES_MIDDLEWARE_AUTH_ENABLED"
  "AGENTA_SERVICES_MIDDLEWARE_CACHING_ENABLED"
  "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS"
  "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER"
  "DAYTONA_API_KEY"
  "DAYTONA_API_URL"
  "DAYTONA_SNAPSHOT"
  "DAYTONA_TARGET"
  "ALEPHALPHA_API_KEY"
  "ANTHROPIC_API_KEY"
  "ANYSCALE_API_KEY"
  "COHERE_API_KEY"
  "DEEPINFRA_API_KEY"
  "GEMINI_API_KEY"
  "GROQ_API_KEY"
  "MINIMAX_API_KEY"
  "MISTRAL_API_KEY"
  "OPENAI_API_KEY"
  "OPENROUTER_API_KEY"
  "PERPLEXITYAI_API_KEY"
  "TOGETHERAI_API_KEY"
  "XAI_API_KEY"
-}}
{{- $allowed = concat $allowed (keys (default dict (default dict .Values.secrets).llmProviders)) -}}
{{- if not (or $agenta.apiInternalUrl $runnerUsesDefault) -}}
{{- $allowed = without $allowed "AGENTA_API_INTERNAL_URL" -}}
{{- end -}}
{{- $kept := list -}}
{{- range (include "agenta.commonEnv" . | fromYamlArray) -}}
{{- if has .name $allowed -}}
{{- $kept = append $kept . -}}
{{- end -}}
{{- end -}}
{{- if $kept -}}
{{ toYaml $kept }}
{{- end }}
{{- end }}

{{/* ================================================================
   The Secret that holds AGENTA_ADMIN_KEY. It is a Secret of its own, so a
   workload or a person that can read the shared Secret does not get the
   admin key. Only the api Deployment references it.
   ================================================================ */}}
{{- define "agenta.adminKeySecretName" -}}
{{- $secrets := default dict .Values.secrets -}}
{{- if $secrets.existingSecret -}}
{{- $secrets.existingAdminKeySecret -}}
{{- else -}}
{{- include "agenta.fullname" . }}-admin-key
{{- end -}}
{{- end }}

{{/* ================================================================
   The key of the maintenance routes. The api checks it, and the cron
   jobs send it. Rendered into those two Deployments only.
   ================================================================ */}}
{{- define "agenta.maintenanceKeyEnv" -}}
- name: AGENTA_MAINTENANCE_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_MAINTENANCE_KEY
{{- end }}

{{/* ================================================================
   The private port settings of the api container: the port number and
   the two keys. Rendered into the api Deployment ONLY.
   ================================================================ */}}
{{- define "agenta.privatePortEnv" -}}
- name: AGENTA_API_PRIVATE_PORT
  value: {{ include "agenta.api.privatePort" . | quote }}
{{- /* Set here, so that a ConfigMap or Secret loaded with api.envFrom cannot turn it
       on: an explicit env entry wins over envFrom. agenta.validatePrivatePort refuses
       the same name in api.env and api.extraEnv. */}}
- name: AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED
  value: "false"
- name: AGENTA_ADMIN_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.adminKeySecretName" . }}
      key: AGENTA_ADMIN_KEY
{{ include "agenta.maintenanceKeyEnv" . }}
{{- end }}

{{/* ================================================================
   Common environment variables shared by api, workers, cron, alembic.
   Inlines the legacy `backendOptionalEnv` block.
   ================================================================ */}}
{{- define "agenta.commonEnv" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- $runCredential := default dict $agenta.runCredential -}}
{{- $authTotalLimit := default dict $agenta.authTotalLimit -}}
{{- $access := default dict $agenta.access -}}
{{- $aiServices := default dict $agenta.aiServices -}}
{{- $agentaApi := default dict $agenta.api -}}
{{- $apiCaching := default dict $agentaApi.caching -}}
{{- $logging := default dict $agenta.logging -}}
{{- $otlp := default dict $agenta.otlp -}}
{{- $agentaServices := default dict $agenta.services -}}
{{- $svcCode := default dict $agentaServices.code -}}
{{- $svcMiddleware := default dict $agentaServices.middleware -}}
{{- $rv := default dict .Values.redisVolatile -}}
{{- $rd := default dict .Values.redisDurable -}}
{{- $posthog := default dict $values.posthog -}}
{{- $sendgrid := default dict $values.sendgrid -}}
{{- $composio := default dict $values.composio -}}
{{- $cf := default dict (default dict $values.cloudflare).turnstile -}}
{{- $loops := default dict .Values.loops -}}
{{- $crisp := default dict .Values.crisp -}}
{{- $daytona := default dict .Values.daytona -}}
{{- $secrets := default dict .Values.secrets -}}
{{- $identity := default dict .Values.identity -}}
{{- $llm := default dict .Values.llm -}}
{{- $supertokensCfg := default dict $values.supertokens -}}
- name: AGENTA_LICENSE
  value: {{ include "agenta.edition" . | quote }}
{{- $core := include "agenta.postgresUriCore" . }}
{{- $tracing := include "agenta.postgresUriTracing" . }}
{{- $supertokensUri := include "agenta.postgresUriSupertokens" . }}
{{- if contains "$(POSTGRES_PASSWORD)" (cat $core $tracing $supertokensUri) }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: POSTGRES_PASSWORD
{{- end }}
- name: AGENTA_AUTH_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_AUTH_KEY
{{- /* Optional. With secrets.existingSecret the chart cannot see whether the key is there. */}}
{{- if or $agenta.secretTokenKey $secrets.existingSecret }}
- name: AGENTA_SECRET_TOKEN_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_SECRET_TOKEN_KEY
      {{- if $secrets.existingSecret }}
      optional: true
      {{- end }}
{{- end }}
- name: AGENTA_CRYPT_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_CRYPT_KEY
{{- if eq (include "agenta.store.enabled" .) "true" }}
{{- $store := default dict .Values.store }}
{{- /* An explicit store.endpointUrl always wins, even with SeaweedFS bundled. A Daytona
       sandbox runs outside the cluster and cannot resolve the in-cluster Service name, so
       it needs a public URL. Expose the bundled store through store.seaweedfs.ingress and
       set store.endpointUrl to that hostname. Compose does the same with
       AGENTA_STORE_TRAEFIK_ENABLE plus AGENTA_STORE_DOMAIN. The internal Service URL stays
       the fallback for a cluster-only deployment. */}}
- name: AGENTA_STORE_ENDPOINT_URL
  {{- if $store.endpointUrl }}
  value: {{ $store.endpointUrl | quote }}
  {{- else if eq (include "agenta.seaweedfs.enabled" .) "true" }}
  value: {{ printf "http://%s-seaweedfs:%v" (include "agenta.fullname" .) (include "agenta.seaweedfs.port" .) | quote }}
  {{- else }}
  value: ""
  {{- end }}
{{- if $store.stsEndpointUrl }}
- name: AGENTA_STORE_STS_ENDPOINT_URL
  value: {{ $store.stsEndpointUrl | quote }}
{{- end }}
- name: AGENTA_STORE_REGION
  value: {{ default "us-east-1" $store.region | quote }}
- name: AGENTA_STORE_BUCKET
  value: {{ default "agenta-store" $store.bucket | quote }}
{{- if $store.namespace }}
- name: AGENTA_STORE_NAMESPACE
  value: {{ $store.namespace | quote }}
{{- end }}
- name: AGENTA_STORE_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_STORE_ACCESS_KEY
- name: AGENTA_STORE_SECRET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_STORE_SECRET_KEY
{{- if $store.signingKey }}
- name: AGENTA_STORE_SIGNING_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_STORE_SIGNING_KEY
{{- end }}
{{- /* A signing key selects SeaweedFS as the store, in this chart or outside it. The API then
       signs web-identity tokens and does not start without the JWT key. */}}
{{- if or $store.signingKey (eq (include "agenta.seaweedfs.enabled" .) "true") }}
- name: AGENTA_STORE_JWT_ISSUER
  value: {{ default (printf "http://%s-api:%v" (include "agenta.fullname" .) (include "agenta.api.port" .)) $store.jwtIssuer | quote }}
{{- if or $store.jwtPrivateKey (and $store.signingKey (default dict .Values.secrets).existingSecret) }}
- name: AGENTA_STORE_JWT_PRIVATE_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_STORE_JWT_PRIVATE_KEY
{{- end }}
{{- end }}
{{- end }}
{{- if $rv.password }}
- name: REDIS_VOLATILE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: REDIS_VOLATILE_PASSWORD
{{- end }}
{{- if $rd.password }}
- name: REDIS_DURABLE_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: REDIS_DURABLE_PASSWORD
{{- end }}
{{- include "agenta.heartbeatEnv" . }}
- name: AGENTA_WEB_URL
  value: {{ include "agenta.webUrlEffective" . | quote }}
- name: AGENTA_SERVICES_URL
  value: {{ include "agenta.servicesUrlEffective" . | quote }}
{{- $servicesInternalUrl := include "agenta.servicesInternalUrlEffective" . }}
{{- if $servicesInternalUrl }}
- name: AGENTA_SERVICES_INTERNAL_URL
  value: {{ $servicesInternalUrl | quote }}
{{- end }}
- name: AGENTA_API_URL
  value: {{ include "agenta.apiUrlEffective" . | quote }}
{{- include "agenta.apiInternalUrlEnv" . }}
- name: POSTGRES_URI_CORE
  value: {{ $core | quote }}
- name: POSTGRES_URI_TRACING
  value: {{ $tracing | quote }}
- name: POSTGRES_URI_SUPERTOKENS
  value: {{ $supertokensUri | quote }}
- name: REDIS_URI
  value: {{ include "agenta.redisVolatileUri" . | quote }}
- name: REDIS_URI_VOLATILE
  value: {{ include "agenta.redisVolatileUri" . | quote }}
- name: REDIS_URI_DURABLE
  value: {{ include "agenta.redisDurableUri" . | quote }}
- name: SUPERTOKENS_URI_CORE
  value: {{ include "agenta.supertokensUri" . | quote }}
- name: SUPERTOKENS_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: SUPERTOKENS_API_KEY
      {{- if and (eq (include "agenta.supertokens.enabled" .) "false") (not $supertokensCfg.apiKey) }}
      optional: true
      {{- end }}
- name: POSTHOG_API_KEY
  value: {{ $posthog.apiKey | default "" | quote }}
{{- if $posthog.apiUrl }}
- name: POSTHOG_API_URL
  value: {{ $posthog.apiUrl | quote }}
{{- end }}
{{- $telemetry := default dict .Values.telemetry }}
{{- $releases := default dict .Values.releases }}
- name: AGENTA_DEPLOYMENT_METHOD
  value: "helm"
- name: AGENTA_TELEMETRY_ENABLED
  value: {{ ternary "true" "false" (ne $telemetry.enabled false) | quote }}
{{- with $telemetry.instanceKind }}
- name: AGENTA_TELEMETRY_INSTANCE_KIND
  value: {{ . | quote }}
{{- end }}
- name: AGENTA_UPDATE_CHECK_ENABLED
  value: {{ ternary "true" "false" (ne $releases.updateCheckEnabled false) | quote }}
- name: SENDGRID_FROM_ADDRESS
  value: {{ $sendgrid.fromEmail | default $sendgrid.fromAddress | default "" | quote }}
{{- include "agenta.smtpEnv" . }}
- name: COMPOSIO_API_URL
  value: {{ $composio.apiUrl | default "" | quote }}
- name: CLOUDFLARE_TURNSTILE_SITE_KEY
  value: {{ $cf.siteKey | default "" | quote }}
{{- if $cf.allowedHostnames }}
- name: CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES
  value: {{ $cf.allowedHostnames | quote }}
{{- end }}
{{- if hasKey $access "emailDisabled" }}
- name: AGENTA_ACCESS_EMAIL_DISABLED
  value: {{ $access.emailDisabled | quote }}
{{- end }}
{{- if hasKey $runCredential "deadlineSeconds" }}
- name: AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS
  value: {{ $runCredential.deadlineSeconds | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "enabled" }}
- name: AGENTA_AUTH_TOTAL_LIMIT_ENABLED
  value: {{ $authTotalLimit.enabled | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "routeWindowSeconds" }}
- name: AGENTA_AUTH_TOTAL_ROUTE_WINDOW_SECONDS
  value: {{ $authTotalLimit.routeWindowSeconds | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "discoverPerWindow" }}
- name: AGENTA_AUTH_TOTAL_DISCOVER_PER_WINDOW
  value: {{ $authTotalLimit.discoverPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "codeRequestsPerWindow" }}
- name: AGENTA_AUTH_TOTAL_CODE_REQUESTS_PER_WINDOW
  value: {{ $authTotalLimit.codeRequestsPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "codeEntriesPerWindow" }}
- name: AGENTA_AUTH_TOTAL_CODE_ENTRIES_PER_WINDOW
  value: {{ $authTotalLimit.codeEntriesPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupWindowSeconds" }}
- name: AGENTA_AUTH_TOTAL_SIGNUP_WINDOW_SECONDS
  value: {{ $authTotalLimit.signupWindowSeconds | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsEmailOtpPerWindow" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_OTP_PER_WINDOW
  value: {{ $authTotalLimit.signupsEmailOtpPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsEmailPasswordPerWindow" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_PASSWORD_PER_WINDOW
  value: {{ $authTotalLimit.signupsEmailPasswordPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsSocialPerWindow" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_SOCIAL_PER_WINDOW
  value: {{ $authTotalLimit.signupsSocialPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsSsoPerWindow" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_SSO_PER_WINDOW
  value: {{ $authTotalLimit.signupsSsoPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsInvitationPerWindow" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_INVITATION_PER_WINDOW
  value: {{ $authTotalLimit.signupsInvitationPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsAdminPerWindow" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_ADMIN_PER_WINDOW
  value: {{ $authTotalLimit.signupsAdminPerWindow | int64 | quote }}
{{- end }}
{{- if hasKey $authTotalLimit "signupsOpenPerDay" }}
- name: AGENTA_AUTH_TOTAL_SIGNUPS_OPEN_PER_DAY
  value: {{ $authTotalLimit.signupsOpenPerDay | int64 | quote }}
{{- end }}
{{- if hasKey $access "personalAccountsEnabled" }}
- name: AGENTA_ACCESS_PERSONAL_ACCOUNTS_ENABLED
  value: {{ $access.personalAccountsEnabled | quote }}
{{- end }}
{{- if $supertokensCfg.application }}
- name: SUPERTOKENS_APPLICATION
  value: {{ $supertokensCfg.application | quote }}
{{- end }}
{{- if $supertokensCfg.tenant }}
- name: SUPERTOKENS_TENANT
  value: {{ $supertokensCfg.tenant | quote }}
{{- end }}
{{- if $supertokensCfg.passwordPolicy }}
- name: SUPERTOKENS_PASSWORD_POLICY
  value: {{ $supertokensCfg.passwordPolicy | quote }}
{{- end }}
{{- if $supertokensCfg.passwordMinLength }}
- name: SUPERTOKENS_PASSWORD_MIN_LENGTH
  value: {{ $supertokensCfg.passwordMinLength | quote }}
{{- end }}
{{- if $supertokensCfg.passwordMaxLength }}
- name: SUPERTOKENS_PASSWORD_MAX_LENGTH
  value: {{ $supertokensCfg.passwordMaxLength | quote }}
{{- end }}
{{- if $supertokensCfg.passwordRegex }}
- name: SUPERTOKENS_PASSWORD_REGEX
  value: {{ $supertokensCfg.passwordRegex | quote }}
{{- end }}
{{- if $access.allowedDomains }}
- name: AGENTA_ACCESS_ALLOWED_DOMAINS
  value: {{ $access.allowedDomains | quote }}
{{- end }}
{{- if $access.blockedDomains }}
- name: AGENTA_ACCESS_BLOCKED_DOMAINS
  value: {{ $access.blockedDomains | quote }}
{{- end }}
{{- if $access.blockedEmails }}
- name: AGENTA_ACCESS_BLOCKED_EMAILS
  value: {{ $access.blockedEmails | quote }}
{{- end }}
{{- if $access.maxOwnedOrganizations }}
- name: AGENTA_ACCESS_MAX_OWNED_ORGANIZATIONS
  value: {{ $access.maxOwnedOrganizations | quote }}
{{- end }}
{{- if $access.trustedProxyHops }}
- name: AGENTA_ACCESS_TRUSTED_PROXY_HOPS
  value: {{ $access.trustedProxyHops | quote }}
{{- end }}
{{- if $access.trustCloudflareIp }}
- name: AGENTA_ACCESS_TRUST_CLOUDFLARE_IP
  value: {{ $access.trustCloudflareIp | quote }}
{{- end }}
{{- if $access.allowedOwnerEmails }}
- name: AGENTA_ACCESS_ALLOWED_OWNER_EMAILS
  value: {{ $access.allowedOwnerEmails | quote }}
{{- end }}
{{- with $access.plans }}
- name: AGENTA_ACCESS_PLANS
  value: {{ toJson . | quote }}
{{- end }}
{{- with $access.roles }}
- name: AGENTA_ACCESS_ROLES
  value: {{ toJson . | quote }}
{{- end }}
{{- with $access.rolesOverlay }}
- name: AGENTA_ACCESS_ROLES_OVERLAY
  value: {{ toJson . | quote }}
{{- end }}
{{- if $access.defaultPlan }}
- name: AGENTA_ACCESS_DEFAULT_PLAN
  value: {{ $access.defaultPlan | quote }}
{{- end }}
{{- with $access.defaultPlanOverlay }}
- name: AGENTA_ACCESS_DEFAULT_PLAN_OVERLAY
  value: {{ toJson . | quote }}
{{- end }}
{{- /* agenta.aiServices — AI service endpoint + auth */}}
{{- if $aiServices.apiUrl }}
- name: AGENTA_AI_SERVICES_API_URL
  value: {{ $aiServices.apiUrl | quote }}
{{- end }}
{{- if $aiServices.environmentSlug }}
- name: AGENTA_AI_SERVICES_ENVIRONMENT_SLUG
  value: {{ $aiServices.environmentSlug | quote }}
{{- end }}
{{- if $aiServices.apiKey }}
- name: AGENTA_AI_SERVICES_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_AI_SERVICES_API_KEY
      optional: true
{{- end }}
{{- if $aiServices.refinePromptKey }}
- name: AGENTA_AI_SERVICES_REFINE_PROMPT_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: AGENTA_AI_SERVICES_REFINE_PROMPT_KEY
      optional: true
{{- end }}
{{- /* agenta.api.caching — request-cache toggle */}}
{{- if hasKey $apiCaching "enabled" }}
- name: AGENTA_API_CACHING_ENABLED
  value: {{ $apiCaching.enabled | quote }}
{{- end }}
{{- /* agenta.api.docsEnabled — interactive API docs pages */}}
{{- if hasKey $agentaApi "docsEnabled" }}
- name: AGENTA_API_DOCS_ENABLED
  value: {{ $agentaApi.docsEnabled | quote }}
{{- end }}
{{- /* agenta.logging — log destination + levels */}}
{{- if hasKey $logging "consoleEnabled" }}
- name: AGENTA_LOGGING_CONSOLE_ENABLED
  value: {{ $logging.consoleEnabled | quote }}
{{- end }}
{{- if $logging.consoleLevel }}
- name: AGENTA_LOGGING_CONSOLE_LEVEL
  value: {{ $logging.consoleLevel | quote }}
{{- end }}
{{- if hasKey $logging "fileEnabled" }}
- name: AGENTA_LOGGING_FILE_ENABLED
  value: {{ $logging.fileEnabled | quote }}
{{- end }}
{{- if $logging.fileLevel }}
- name: AGENTA_LOGGING_FILE_LEVEL
  value: {{ $logging.fileLevel | quote }}
{{- end }}
{{- if $logging.filePath }}
- name: AGENTA_LOGGING_FILE_PATH
  value: {{ $logging.filePath | quote }}
{{- end }}
{{- if hasKey $logging "otlpEnabled" }}
- name: AGENTA_LOGGING_OTLP_ENABLED
  value: {{ $logging.otlpEnabled | quote }}
{{- end }}
{{- if $logging.otlpLevel }}
- name: AGENTA_LOGGING_OTLP_LEVEL
  value: {{ $logging.otlpLevel | quote }}
{{- end }}
{{- /* agenta.otlp — OTLP ingestion knobs */}}
{{- if $otlp.maxBatchBytes }}
- name: AGENTA_OTLP_MAX_BATCH_BYTES
  value: {{ $otlp.maxBatchBytes | quote }}
{{- end }}
{{- /* Whether user code may run outside a sandbox. See the agenta.unsandboxedCodeAllowed
     helper above; the runner renders the same value, and agenta.validateUnsandboxedCode
     refuses a per-component override. */}}
{{- $unsandboxedCode := include "agenta.unsandboxedCodeAllowed" . }}
{{- if $unsandboxedCode }}
- name: AGENTA_UNSANDBOXED_CODE_ALLOWED
  value: {{ $unsandboxedCode | quote }}
{{- end }}
{{- /* The master key of the stored secrets. In commonEnv, because the API, the workers and the
     migration job must agree on it: one that has another value refuses to start or cannot open
     the secrets. */}}
{{- with $agenta.secretsKmsKeyName }}
- name: AGENTA_SECRETS_KMS_KEY_NAME
  value: {{ . | quote }}
{{- end }}
{{- if $agenta.secretsLocalKeyAllowed }}
- name: AGENTA_SECRETS_LOCAL_KEY_ALLOWED
  value: "true"
{{- end }}
{{- /* agenta.insecureEgressAllowed — the outbound address guard override. See
     the agenta.insecureEgressAllowed helper above; the runner renders the same value. */}}
{{- $insecureEgress := include "agenta.insecureEgressAllowed" . }}
{{- if $insecureEgress }}
- name: AGENTA_INSECURE_EGRESS_ALLOWED
  value: {{ $insecureEgress | quote }}
{{- end }}
{{- /* Agenta gateways — the four switches api/oss/src/utils/env.py resolves. They belong in
     commonEnv because that is this chart's equivalent of the one env file compose hands to
     api, workers and cron: the settings object is a module-level singleton in the API image,
     so a worker or the cron container that resolved a different value than the API would be
     the bug.
     Until this block existed the documented keys were accepted and ignored: the schema's root
     is additionalProperties:true, so `mcpGateway: {enabled: false}` installed cleanly and
     changed nothing. */}}
{{- $llmGateway := default dict .Values.llmGateway -}}
{{- $mcpGateway := default dict .Values.mcpGateway -}}
{{- $gatewayEgress := default dict .Values.gatewayEgress -}}
{{- $gatewayCredentials := default dict .Values.gatewayCredentials -}}
{{- if hasKey $llmGateway "enabled" }}
- name: AGENTA_LLM_GATEWAY_ENABLED
  value: {{ $llmGateway.enabled | quote }}
{{- end }}
{{- if hasKey $mcpGateway "enabled" }}
- name: AGENTA_MCP_GATEWAY_ENABLED
  value: {{ $mcpGateway.enabled | quote }}
{{- end }}
{{- /* A YAML list, joined here, the way agentRunner.providers.enabled already is: the
     application parses one comma-separated string, and a list is what an operator can extend
     from a second values file without re-typing the whole line. A plain string is accepted
     too, so a value pasted straight out of the compose env file still works. */}}
{{- if $mcpGateway.hostAllowlist }}
- name: AGENTA_MCP_GATEWAY_HOST_ALLOWLIST
  {{- if kindIs "string" $mcpGateway.hostAllowlist }}
  value: {{ $mcpGateway.hostAllowlist | quote }}
  {{- else }}
  value: {{ join "," $mcpGateway.hostAllowlist | quote }}
  {{- end }}
{{- end }}
{{- if hasKey $gatewayEgress "insecureAllowed" }}
- name: AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED
  value: {{ $gatewayEgress.insecureAllowed | quote }}
{{- end }}
{{- /* Unset by default, so the application's own 43200s default applies. Rendering an empty
     string here instead would be read as "no TTL configured" by nobody: the parser sees a
     value and has to reject it. */}}
{{- if $gatewayCredentials.ttlSeconds }}
- name: AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS
  value: {{ $gatewayCredentials.ttlSeconds | quote }}
{{- end }}
{{- /* agenta.services.code — SDK sandbox runner selector */}}
{{- if $svcCode.sandboxRunner }}
- name: AGENTA_SERVICES_CODE_SANDBOX_RUNNER
  value: {{ $svcCode.sandboxRunner | quote }}
{{- end }}
{{- /* agent runner sandbox provider registry — one operator entry, read by api/web/services and the runner */}}
{{- $runnerProviders := default dict (default dict .Values.agentRunner).providers }}
- name: AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS
  value: {{ join "," (default (list "local") $runnerProviders.enabled) | quote }}
- name: AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER
  value: {{ default "local" $runnerProviders.default | quote }}
{{- /* agenta.services.middleware — SDK middleware toggles */}}
{{- if hasKey $svcMiddleware "authEnabled" }}
- name: AGENTA_SERVICES_MIDDLEWARE_AUTH_ENABLED
  value: {{ $svcMiddleware.authEnabled | quote }}
{{- end }}
{{- if hasKey $svcMiddleware "cachingEnabled" }}
- name: AGENTA_SERVICES_MIDDLEWARE_CACHING_ENABLED
  value: {{ $svcMiddleware.cachingEnabled | quote }}
{{- end }}
{{- /* crisp — surfaced as NEXT_PUBLIC_CRISP_WEBSITE_ID to the web container */}}
{{- if $crisp.websiteId }}
- name: CRISP_WEBSITE_ID
  value: {{ $crisp.websiteId | quote }}
{{- end }}
{{- /* daytona — sandbox runner config read by the agenta SDK */}}
{{- if $daytona.apiUrl }}
- name: DAYTONA_API_URL
  value: {{ $daytona.apiUrl | quote }}
{{- end }}
{{- if $daytona.snapshot }}
- name: DAYTONA_SNAPSHOT
  value: {{ $daytona.snapshot | quote }}
{{- end }}
{{- if $daytona.target }}
- name: DAYTONA_TARGET
  value: {{ $daytona.target | quote }}
{{- end }}
{{- if $daytona.apiKey }}
- name: DAYTONA_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: DAYTONA_API_KEY
      optional: true
{{- end }}
{{- /* loops — transactional email */}}
{{- if $loops.apiKey }}
- name: LOOPS_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: LOOPS_API_KEY
      optional: true
{{- end }}
{{- with $secrets.oauth }}
{{- range $key, $val := . }}
- name: {{ $key }}
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" $ }}
      key: {{ $key }}
      optional: true
{{- end }}
{{- end }}
{{- with $secrets.llmProviders }}
{{- range $key, $val := . }}
- name: {{ $key }}
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" $ }}
      key: {{ $key }}
      optional: true
{{- end }}
{{- end }}
{{- /* identity.<provider> — structured OAuth/OIDC (v0.100.3+) */}}
{{- $identityEnvVars := list }}
{{- with $identity.apple }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "APPLE_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "APPLE_OAUTH_CLIENT_SECRET" }}{{- end }}{{- if .keyId }}{{- $identityEnvVars = append $identityEnvVars "APPLE_KEY_ID" }}{{- end }}{{- if .privateKey }}{{- $identityEnvVars = append $identityEnvVars "APPLE_PRIVATE_KEY" }}{{- end }}{{- if .teamId }}{{- $identityEnvVars = append $identityEnvVars "APPLE_TEAM_ID" }}{{- end }}{{- end }}
{{- with $identity.azureAd }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "AZURE_AD_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "AZURE_AD_OAUTH_CLIENT_SECRET" }}{{- end }}{{- if .directoryId }}{{- $identityEnvVars = append $identityEnvVars "AZURE_AD_DIRECTORY_ID" }}{{- end }}{{- end }}
{{- with $identity.bitbucket }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "BITBUCKET_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "BITBUCKET_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.boxySaml }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "BOXY_SAML_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "BOXY_SAML_OAUTH_CLIENT_SECRET" }}{{- end }}{{- if .url }}{{- $identityEnvVars = append $identityEnvVars "BOXY_SAML_URL" }}{{- end }}{{- end }}
{{- with $identity.discord }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "DISCORD_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "DISCORD_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.facebook }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "FACEBOOK_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "FACEBOOK_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.github }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "GITHUB_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "GITHUB_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.gitlab }}{{- if .baseUrl }}{{- $identityEnvVars = append $identityEnvVars "GITLAB_BASE_URL" }}{{- end }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "GITLAB_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "GITLAB_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.google }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "GOOGLE_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "GOOGLE_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.googleWorkspaces }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "GOOGLE_WORKSPACES_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "GOOGLE_WORKSPACES_OAUTH_CLIENT_SECRET" }}{{- end }}{{- if .hd }}{{- $identityEnvVars = append $identityEnvVars "GOOGLE_WORKSPACES_HD" }}{{- end }}{{- end }}
{{- with $identity.linkedin }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "LINKEDIN_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "LINKEDIN_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- with $identity.okta }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "OKTA_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "OKTA_OAUTH_CLIENT_SECRET" }}{{- end }}{{- if .domain }}{{- $identityEnvVars = append $identityEnvVars "OKTA_DOMAIN" }}{{- end }}{{- end }}
{{- with $identity.twitter }}{{- if .clientId }}{{- $identityEnvVars = append $identityEnvVars "TWITTER_OAUTH_CLIENT_ID" }}{{- end }}{{- if .clientSecret }}{{- $identityEnvVars = append $identityEnvVars "TWITTER_OAUTH_CLIENT_SECRET" }}{{- end }}{{- end }}
{{- range $envName := $identityEnvVars }}
- name: {{ $envName }}
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" $ }}
      key: {{ $envName }}
      optional: true
{{- end }}
{{- /* llm.<provider> — structured LLM API keys (v0.100.3+) */}}
{{- $llmEnvVars := list }}
{{- if $llm.alephalpha }}{{- $llmEnvVars = append $llmEnvVars "ALEPHALPHA_API_KEY" }}{{- end }}
{{- if $llm.anthropic }}{{- $llmEnvVars = append $llmEnvVars "ANTHROPIC_API_KEY" }}{{- end }}
{{- if $llm.anyscale }}{{- $llmEnvVars = append $llmEnvVars "ANYSCALE_API_KEY" }}{{- end }}
{{- if $llm.cohere }}{{- $llmEnvVars = append $llmEnvVars "COHERE_API_KEY" }}{{- end }}
{{- if $llm.deepinfra }}{{- $llmEnvVars = append $llmEnvVars "DEEPINFRA_API_KEY" }}{{- end }}
{{- if $llm.gemini }}{{- $llmEnvVars = append $llmEnvVars "GEMINI_API_KEY" }}{{- end }}
{{- if $llm.groq }}{{- $llmEnvVars = append $llmEnvVars "GROQ_API_KEY" }}{{- end }}
{{- if $llm.minimax }}{{- $llmEnvVars = append $llmEnvVars "MINIMAX_API_KEY" }}{{- end }}
{{- if $llm.mistral }}{{- $llmEnvVars = append $llmEnvVars "MISTRAL_API_KEY" }}{{- end }}
{{- if $llm.openai }}{{- $llmEnvVars = append $llmEnvVars "OPENAI_API_KEY" }}{{- end }}
{{- if $llm.openrouter }}{{- $llmEnvVars = append $llmEnvVars "OPENROUTER_API_KEY" }}{{- end }}
{{- if $llm.perplexityai }}{{- $llmEnvVars = append $llmEnvVars "PERPLEXITYAI_API_KEY" }}{{- end }}
{{- if $llm.togetherai }}{{- $llmEnvVars = append $llmEnvVars "TOGETHERAI_API_KEY" }}{{- end }}
{{- if $llm.xai }}{{- $llmEnvVars = append $llmEnvVars "XAI_API_KEY" }}{{- end }}
{{- range $envName := $llmEnvVars }}
- name: {{ $envName }}
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" $ }}
      key: {{ $envName }}
      optional: true
{{- end }}
{{- if $sendgrid.apiKey }}
- name: SENDGRID_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: SENDGRID_API_KEY
      optional: true
{{- end }}
{{- if $composio.apiKey }}
- name: COMPOSIO_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: COMPOSIO_API_KEY
      optional: true
{{- end }}
{{- if $cf.secretKey }}
- name: CLOUDFLARE_TURNSTILE_SECRET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "agenta.secretName" . }}
      key: CLOUDFLARE_TURNSTILE_SECRET_KEY
{{- end }}
{{- end }}

{{/* ================================================================
   Wait-for-postgres init container (used when postgresql.enabled)
   ================================================================ */}}
{{- define "agenta.waitForPostgres" -}}
- name: wait-for-postgres
  image: busybox:1
  command:
    - sh
    - -c
    - |
      echo "Waiting for PostgreSQL at {{ include "agenta.postgresHost" . }}:{{ include "agenta.postgresPort" . }}..."
      until nc -z {{ include "agenta.postgresHost" . }} {{ include "agenta.postgresPort" . }}; do
        echo "PostgreSQL not ready, retrying in 2s..."
        sleep 2
      done
      echo "PostgreSQL is ready."
{{- end }}

{{/* ================================================================
   Wait-for-redis init containers (volatile + durable)
   ================================================================ */}}
{{/* ================================================================
   Combined wait-for init containers. Callers must check truthiness
   of the result before rendering `initContainers:`, since k8s rejects
   an empty list.
   ================================================================ */}}
{{- define "agenta.initContainers" -}}
{{- if eq (include "agenta.postgresql.enabled" .) "true" }}
{{- include "agenta.waitForPostgres" . }}
{{- end }}
{{- include "agenta.waitForRedis" . }}
{{- end }}

{{- define "agenta.waitForRedis" -}}
{{- if eq (include "agenta.redisVolatile.enabled" .) "true" }}
- name: wait-for-redis-volatile
  image: busybox:1
  command:
    - sh
    - -c
    - |
      echo "Waiting for Redis Volatile at {{ include "agenta.fullname" . }}-redis-volatile:{{ include "agenta.redisVolatile.port" . }}..."
      until nc -z {{ include "agenta.fullname" . }}-redis-volatile {{ include "agenta.redisVolatile.port" . }}; do
        echo "Redis Volatile not ready, retrying in 2s..."
        sleep 2
      done
      echo "Redis Volatile is ready."
{{- end }}
{{- if eq (include "agenta.redisDurable.enabled" .) "true" }}
- name: wait-for-redis-durable
  image: busybox:1
  command:
    - sh
    - -c
    - |
      echo "Waiting for Redis Durable at {{ include "agenta.fullname" . }}-redis-durable:{{ include "agenta.redisDurable.port" . }}..."
      until nc -z {{ include "agenta.fullname" . }}-redis-durable {{ include "agenta.redisDurable.port" . }}; do
        echo "Redis Durable not ready, retrying in 2s..."
        sleep 2
      done
      echo "Redis Durable is ready."
{{- end }}
{{- end }}

{{/* ================================================================
   Availability under disruption.

   Kubernetes moves pods off a node whenever the platform needs that node:
   an upgrade, a repair, or a scale-down that packs pods onto fewer nodes.
   On GKE Autopilot that happens without warning and is not a fault. Two
   objects decide what it costs:

     * a PodDisruptionBudget, which tells the platform how many pods of a
       workload may be down at once for a VOLUNTARY disruption. Autopilot
       respects it for one hour during a node upgrade, then proceeds anyway,
       and never for a node that fails outright.
     * topologySpreadConstraints, which keep the replicas of a workload on
       different nodes and zones, so one node carries at most one of them.

   A workload with one replica cannot survive its node being cleared, with
   or without a budget. Give any workload that must stay reachable two
   replicas. Every workload therefore gets the same budget,
   `maxUnavailable: 1`, whatever its replica count: with two or more
   replicas one pod may go at a time, and with one replica the budget
   permits the eviction rather than deferring it. A budget that allows zero
   disruptions over a single pod (`minAvailable: 1`) protects nothing and
   stops the platform from draining that node for its whole grace period.

   `podDisruptionBudgets.enabled` (default true) and
   `topologySpread.enabled` (default true) turn the whole mechanism off for
   an install that manages placement itself. Per workload,
   `<workload>.pdb.maxUnavailable` and `<workload>.pdb.minAvailable`
   override the default, and `<workload>.topologySpreadConstraints` replaces
   the generated list.
   ================================================================ */}}

{{/* Every schedulable workload: the component label, its values key, and
     whether the chart enables it. The alembic Job is deliberately absent:
     a migration is not a service, and a budget would block the node that
     runs it. */}}
{{- define "agenta.workloads" -}}
- component: api
  key: api
  replicas: {{ include "agenta.api.replicas" . }}
  enabled: {{ include "agenta.api.enabled" . }}
- component: web-mobile
  key: webMobile
  replicas: {{ include "agenta.webMobile.replicas" . }}
  {{- /* web-mobile-deployment.yaml renders unconditionally, and values.schema.json
         refuses webMobile.enabled: false, so the mobile app is always deployed. */}}
  enabled: true
- component: services
  key: services
  replicas: {{ include "agenta.services.replicas" . }}
  enabled: {{ include "agenta.services.enabled" . }}
- component: runner
  key: agentRunner
  replicas: {{ include "agenta.agentRunner.replicas" . }}
  enabled: {{ include "agenta.agentRunner.enabled" . }}
- component: worker-queues
  key: workerQueues
  replicas: {{ include "agenta.workerQueues.replicas" . }}
  enabled: {{ include "agenta.workerQueues.enabled" . }}
- component: worker-streams
  key: workerStreams
  replicas: {{ include "agenta.workerStreams.replicas" . }}
  enabled: {{ include "agenta.workerStreams.enabled" . }}
- component: cron
  key: cron
  replicas: {{ include "agenta.cron.replicas" . }}
  enabled: {{ include "agenta.cron.enabled" . }}
- component: supertokens
  key: supertokens
  replicas: {{ include "agenta.supertokens.replicas" . }}
  enabled: {{ include "agenta.supertokens.enabled" . }}
- component: redis-volatile
  key: redisVolatile
  replicas: 1
  enabled: {{ include "agenta.redisVolatile.enabled" . }}
- component: redis-durable
  key: redisDurable
  replicas: 1
  enabled: {{ include "agenta.redisDurable.enabled" . }}
- component: seaweedfs
  key: store.seaweedfs
  replicas: 1
  enabled: {{ include "agenta.seaweedfs.enabled" . }}
{{- end }}

{{- define "agenta.podDisruptionBudgets.enabled" -}}
{{- $v := default dict (include "agenta.values" . | fromYaml).podDisruptionBudgets -}}
{{- if hasKey $v "enabled" }}{{ $v.enabled }}{{ else }}true{{ end }}
{{- end }}

{{- define "agenta.topologySpread.enabled" -}}
{{- $v := default dict (include "agenta.values" . | fromYaml).topologySpread -}}
{{- if hasKey $v "enabled" }}{{ $v.enabled }}{{ else }}true{{ end }}
{{- end }}

{{/* The spread constraints of one workload. Argument: a dict with `root`
     (the chart context), `component` (the label value) and `replicas`.

     One replica gets nothing: a constraint on a single pod only risks
     leaving it unschedulable. Two or more get a hard constraint per node
     and a soft one per zone, because a zone can be full while the cluster
     is not. `matchLabelKeys: [pod-template-hash]` scopes both to one
     revision, so the extra pod of a rolling update is not blocked by the
     pods it replaces. */}}
{{- define "agenta.topologySpreadConstraints" -}}
{{- $root := .root -}}
{{- $values := include "agenta.values" $root | fromYaml -}}
{{- $wl := default dict (get $values .key) -}}
{{- /* hasKey, not truthiness. An empty list is falsy in Go templates, so
       `topologySpreadConstraints: []` fell through to the generated block and the
       documented way to remove the constraints quietly regenerated them. */ -}}
{{- if hasKey $wl "topologySpreadConstraints" -}}
{{- with $wl.topologySpreadConstraints }}{{- toYaml . }}{{- end }}
{{- else if and (eq (include "agenta.topologySpread.enabled" $root) "true") (gt (int .replicas) 1) -}}
- maxSkew: 1
  topologyKey: kubernetes.io/hostname
  whenUnsatisfiable: DoNotSchedule
  matchLabelKeys:
    - pod-template-hash
  labelSelector:
    matchLabels:
      {{- include "agenta.selectorLabels" $root | nindent 6 }}
      app.kubernetes.io/component: {{ .component }}
- maxSkew: 1
  topologyKey: topology.kubernetes.io/zone
  whenUnsatisfiable: ScheduleAnyway
  matchLabelKeys:
    - pod-template-hash
  labelSelector:
    matchLabels:
      {{- include "agenta.selectorLabels" $root | nindent 6 }}
      app.kubernetes.io/component: {{ .component }}
{{- end }}
{{- end }}

{{/* ================================================================
   Secret lists per workload (secretAccess in values.yaml).

   Each workload names the keys of the platform Secret (agenta.secretName)
   that it may read. Three helpers apply the lists:

   * agenta.secretAccess.filter renders an env list that a chart helper
     built and drops every entry that reads a platform Secret key which is
     not on the workload's list. The chart's own helpers can stay shared,
     and each workload still gets only its list.
     It also drops a connection string whose password key is not on the
     list: POSTGRES_URI_* and POSTGRESQL_CONNECTION_URI follow
     POSTGRES_PASSWORD, REDIS_URI and
     REDIS_URI_VOLATILE follow REDIS_VOLATILE_PASSWORD, REDIS_URI_DURABLE
     follows REDIS_DURABLE_PASSWORD. An operator URI can hold the password
     as plain text, so the rule does not look at the value.
     Before that, agenta.withoutOperatorEntries drops AGENTA_API_INTERNAL_URL
     when the operator sets it for the workload in env or extraEnv, so the
     name appears once in the container. This rule is not about secrets.
   * agenta.secretAccess.validate fails the render when the operator's
     extraEnv reads a platform Secret key that is not on the list, when
     envFrom pulls the whole platform Secret, or when env or extraEnv sets
     a connection string whose password key is not on the list.
   * agenta.secretAccess.validateRef fails the render when a chart setting
     of the form ...SecretRef points at a platform Secret key that is not on
     the list of a workload that reads it.
   * required-inputs.yaml checks list membership and resolves required
     references before Helm executes migration hooks.

   The bundled database's own Secret (agenta.pgauthSecretName) holds the
   same POSTGRES_PASSWORD, so every helper treats a read of it as a read of
   that key. The admin key's own Secret (agenta.adminKeySecretName) counts as
   AGENTA_ADMIN_KEY in the same way.

   secretAccess.enforce: false turns the validate and validateRef failures
   off. The filter and required input checks always apply.

   tests/test_secret_lists.py renders the chart and compares each workload
   with its exact expected list.
   ================================================================ */}}
{{- define "agenta.secretAccess.list" -}}
{{- $values := include "agenta.values" .ctx | fromYaml -}}
{{- $access := default dict $values.secretAccess -}}
{{- $lists := default dict $access.keys -}}
{{- if not (hasKey $lists .component) -}}
{{- fail (printf "secretAccess.keys.%s is missing. Each workload needs a list of the platform Secret keys it may read." .component) -}}
{{- end -}}
{{- $names := list -}}
{{- $secrets := default dict $values.secrets -}}
{{- $chartKeys := include "agenta.secretAccess.chartKeys" . | fromJson -}}
{{- $reserved := dict
  "secrets.oauth" (concat $chartKeys.core $chartKeys.providers)
  "secrets.llmProviders" (concat $chartKeys.core $chartKeys.identity)
-}}
{{- range $name := (default list (index $lists .component)) -}}
{{- /* The legacy flat maps secrets.oauth and secrets.llmProviders have operator-chosen
       key names, so a list names the map and gets its keys. A map key named like a key
       the chart writes for another purpose does not count: secrets.oauth never stands
       for a core or model provider key, secrets.llmProviders never for a core or
       sign-in key (agenta.secretAccess.chartKeys). */ -}}
{{- if hasKey $reserved $name -}}
{{- range $key := keys (default dict (index $secrets (trimPrefix "secrets." $name))) -}}
{{- if not (has $key (get $reserved $name)) -}}
{{- $names = append $names $key -}}
{{- end -}}
{{- end -}}
{{- else -}}
{{- $names = append $names $name -}}
{{- end -}}
{{- end -}}
{{- toJson $names -}}
{{- end }}

{{- /* The keys the chart itself writes to the platform Secret (templates/secrets.yaml),
       by purpose: core (the platform's own credentials and service keys), providers
       (model provider keys of llm.*) and identity (sign-in provider settings of
       identity.*). tests/test_secret_lists.py probes every key secrets.yaml writes. */ -}}
{{- define "agenta.secretAccess.chartKeys" -}}
{{- dict
  "core" (list
    "AGENTA_AUTH_KEY" "AGENTA_ADMIN_KEY" "AGENTA_MAINTENANCE_KEY" "AGENTA_CRYPT_KEY"
    "AGENTA_SECRET_TOKEN_KEY" "AGENTA_SERVICES_INTERNAL_KEY" "AGENTA_RUNNER_TOKEN"
    "POSTGRES_PASSWORD" "REDIS_VOLATILE_PASSWORD" "REDIS_DURABLE_PASSWORD" "SUPERTOKENS_API_KEY"
    "AGENTA_STORE_ACCESS_KEY" "AGENTA_STORE_SECRET_KEY" "AGENTA_STORE_SIGNING_KEY"
    "AGENTA_STORE_JWT_PRIVATE_KEY" "AGENTA_AI_SERVICES_API_KEY"
    "AGENTA_AI_SERVICES_REFINE_PROMPT_KEY" "SENDGRID_API_KEY" "SMTP_PASSWORD" "LOOPS_API_KEY"
    "COMPOSIO_API_KEY" "COMPOSIO_ORG_API_KEY" "CLOUDFLARE_TURNSTILE_SECRET_KEY"
    "DAYTONA_API_KEY"
    "REDIS_DURABLE_CA_CERT")
  "providers" (list
    "ALEPHALPHA_API_KEY" "ANTHROPIC_API_KEY" "ANYSCALE_API_KEY" "COHERE_API_KEY"
    "DEEPINFRA_API_KEY" "GEMINI_API_KEY" "GROQ_API_KEY" "MINIMAX_API_KEY" "MISTRAL_API_KEY"
    "OPENAI_API_KEY" "OPENROUTER_API_KEY" "PERPLEXITYAI_API_KEY" "TOGETHERAI_API_KEY"
    "XAI_API_KEY")
  "identity" (list
    "APPLE_OAUTH_CLIENT_ID" "APPLE_OAUTH_CLIENT_SECRET" "APPLE_KEY_ID" "APPLE_PRIVATE_KEY"
    "APPLE_TEAM_ID" "AZURE_AD_OAUTH_CLIENT_ID" "AZURE_AD_OAUTH_CLIENT_SECRET"
    "AZURE_AD_DIRECTORY_ID" "BITBUCKET_OAUTH_CLIENT_ID" "BITBUCKET_OAUTH_CLIENT_SECRET"
    "BOXY_SAML_OAUTH_CLIENT_ID" "BOXY_SAML_OAUTH_CLIENT_SECRET" "BOXY_SAML_URL"
    "DISCORD_OAUTH_CLIENT_ID" "DISCORD_OAUTH_CLIENT_SECRET" "FACEBOOK_OAUTH_CLIENT_ID"
    "FACEBOOK_OAUTH_CLIENT_SECRET" "GITHUB_OAUTH_CLIENT_ID" "GITHUB_OAUTH_CLIENT_SECRET"
    "GITLAB_BASE_URL" "GITLAB_OAUTH_CLIENT_ID" "GITLAB_OAUTH_CLIENT_SECRET"
    "GOOGLE_OAUTH_CLIENT_ID" "GOOGLE_OAUTH_CLIENT_SECRET" "GOOGLE_WORKSPACES_OAUTH_CLIENT_ID"
    "GOOGLE_WORKSPACES_OAUTH_CLIENT_SECRET" "GOOGLE_WORKSPACES_HD" "LINKEDIN_OAUTH_CLIENT_ID"
    "LINKEDIN_OAUTH_CLIENT_SECRET" "OKTA_OAUTH_CLIENT_ID" "OKTA_OAUTH_CLIENT_SECRET"
    "OKTA_DOMAIN" "TWITTER_OAUTH_CLIENT_ID" "TWITTER_OAUTH_CLIENT_SECRET")
  | toJson -}}
{{- end }}

{{- /* Connection-string variable name -> the platform key of its password. */ -}}
{{- define "agenta.secretAccess.uriPasswordKeys" -}}
{{- dict
  "POSTGRES_URI" "POSTGRES_PASSWORD"
  "POSTGRES_URI_CORE" "POSTGRES_PASSWORD"
  "POSTGRES_URI_TRACING" "POSTGRES_PASSWORD"
  "POSTGRES_URI_SUPERTOKENS" "POSTGRES_PASSWORD"
  "POSTGRESQL_CONNECTION_URI" "POSTGRES_PASSWORD"
  "REDIS_URI" "REDIS_VOLATILE_PASSWORD"
  "REDIS_URI_VOLATILE" "REDIS_VOLATILE_PASSWORD"
  "REDIS_URI_DURABLE" "REDIS_DURABLE_PASSWORD"
  | toJson -}}
{{- end }}

{{- /* The Secrets the lists cover: the platform Secret, the bundled database's own Secret
       (agenta.pgauthSecretName), whose POSTGRES_PASSWORD is the same password, and the
       Secret that holds AGENTA_ADMIN_KEY (agenta.adminKeySecretName). */ -}}
{{- define "agenta.secretAccess.secretNames" -}}
{{- $platform := include "agenta.secretName" . | toString -}}
{{- $pgauth := include "agenta.pgauthSecretName" . | toString -}}
{{- dict "platform" $platform "pgauth" (ternary "" $pgauth (eq $pgauth $platform)) "admin" (include "agenta.adminKeySecretName" . | toString) | toJson -}}
{{- end }}

{{- /* The platform key a Secret reference reads, or "" when the reference is to another
       Secret. Input: ref (name and key) and secretNames (from agenta.secretAccess.secretNames). */ -}}
{{- define "agenta.secretAccess.refKey" -}}
{{- $refName := toString (default "" (get (default dict .ref) "name")) -}}
{{- if and $refName (eq $refName .secretNames.platform) -}}
{{- toString (get .ref "key") -}}
{{- else if and $refName (eq $refName .secretNames.pgauth) -}}
POSTGRES_PASSWORD
{{- else if and $refName (eq $refName .secretNames.admin) -}}
AGENTA_ADMIN_KEY
{{- end -}}
{{- end }}

{{- define "agenta.secretAccess.filter" -}}
{{- $secretNames := include "agenta.secretAccess.secretNames" .ctx | fromJson -}}
{{- $allowed := include "agenta.secretAccess.list" . | fromJsonArray -}}
{{- $uriPasswordKeys := include "agenta.secretAccess.uriPasswordKeys" . | fromJson -}}
{{- $kept := list -}}
{{- range $entry := (default list (include "agenta.withoutOperatorEntries" . | fromYamlArray)) -}}
{{- $key := include "agenta.secretAccess.refKey" (dict "ref" (dig "valueFrom" "secretKeyRef" dict $entry) "secretNames" $secretNames) -}}
{{- $name := toString (default "" $entry.name) -}}
{{- if and $key (not (has $key $allowed)) -}}
{{- /* dropped: platform key not on this workload's list */ -}}
{{- else if and (hasKey $uriPasswordKeys $name) (not (has (get $uriPasswordKeys $name) $allowed)) -}}
{{- /* dropped: connection string whose password key is not on this workload's list */ -}}
{{- else -}}
{{- $kept = append $kept $entry -}}
{{- end -}}
{{- end -}}
{{- if $kept -}}
{{ toYaml $kept }}
{{- end -}}
{{- end }}

{{- define "agenta.secretAccess.validate" -}}
{{- $values := include "agenta.values" .ctx | fromYaml -}}
{{- $access := default dict $values.secretAccess -}}
{{- if ne (toString $access.enforce) "false" -}}
{{- $secretNames := include "agenta.secretAccess.secretNames" .ctx | fromJson -}}
{{- $allowed := include "agenta.secretAccess.list" . | fromJsonArray -}}
{{- $uriPasswordKeys := include "agenta.secretAccess.uriPasswordKeys" . | fromJson -}}
{{- $names := keys (default dict (get (default dict (index $values .section)) "env")) -}}
{{- range $entry := (default list .extraEnv) -}}
{{- if kindIs "map" $entry -}}
{{- $ref := dig "valueFrom" "secretKeyRef" dict $entry -}}
{{- $key := include "agenta.secretAccess.refKey" (dict "ref" $ref "secretNames" $secretNames) -}}
{{- if and $key (not (has $key $allowed)) -}}
{{- fail (printf "%s.extraEnv reads %s from the Secret %s, but secretAccess.keys.%s does not list %s. Add the key to that list if this workload needs it." $.section (toString $ref.key) (toString $ref.name) $.component $key) -}}
{{- end -}}
{{- $names = append $names (toString (default "" $entry.name)) -}}
{{- end -}}
{{- end -}}
{{- /* A connection string carries its password, so setting one is a read of that key. */ -}}
{{- range $name := $names -}}
{{- if and (hasKey $uriPasswordKeys $name) (not (has (get $uriPasswordKeys $name) $allowed)) -}}
{{- fail (printf "%s sets %s, a connection string that carries %s, but secretAccess.keys.%s does not list %s. Add the key to that list if this workload needs it." $.section $name (get $uriPasswordKeys $name) $.component (get $uriPasswordKeys $name)) -}}
{{- end -}}
{{- end -}}
{{- range $entry := (default list .envFrom) -}}
{{- if kindIs "map" $entry -}}
{{- $refName := toString (default "" (get (default dict $entry.secretRef) "name")) -}}
{{- if and $refName (eq $refName $secretNames.platform) -}}
{{- fail (printf "%s.envFrom pulls the whole platform Secret %s. Read single keys with %s.extraEnv and list them in secretAccess.keys.%s." $.section $refName $.section $.component) -}}
{{- end -}}
{{- if and $refName (eq $refName $secretNames.pgauth) (not (has "POSTGRES_PASSWORD" $allowed)) -}}
{{- fail (printf "%s.envFrom pulls the Secret %s, which holds POSTGRES_PASSWORD, but secretAccess.keys.%s does not list POSTGRES_PASSWORD." $.section $refName $.component) -}}
{{- end -}}
{{- if and $refName (eq $refName $secretNames.admin) (not (has "AGENTA_ADMIN_KEY" $allowed)) -}}
{{- fail (printf "%s.envFrom pulls the Secret %s, which holds AGENTA_ADMIN_KEY, but secretAccess.keys.%s does not list AGENTA_ADMIN_KEY." $.section $refName $.component) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{- /* Input: ctx, setting (the values path, for the message), ref (a dict with name and
       key, or empty) and component (the workload whose container reads it). */ -}}
{{- define "agenta.secretAccess.validateRef" -}}
{{- $values := include "agenta.values" .ctx | fromYaml -}}
{{- $access := default dict $values.secretAccess -}}
{{- $ref := default dict .ref -}}
{{- if and $ref (ne (toString $access.enforce) "false") -}}
{{- $secretNames := include "agenta.secretAccess.secretNames" .ctx | fromJson -}}
{{- $key := include "agenta.secretAccess.refKey" (dict "ref" $ref "secretNames" $secretNames) -}}
{{- if $key -}}
{{- $allowed := include "agenta.secretAccess.list" . | fromJsonArray -}}
{{- if not (has $key $allowed) -}}
{{- fail (printf "%s reads %s from the Secret %s, but secretAccess.keys.%s does not list %s. Add the key to that list if this workload needs it." .setting (toString $ref.key) (toString $ref.name) .component $key) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   A checksum of the whole rendered chart Secret, for the pod annotations
   of the SuperTokens core and of the pods that call it. A change of the
   core key (or of any other value in that Secret) changes the pod
   templates, so helm upgrade restarts those pods with the new values. The
   Secret also holds other random chart values, so the checksum does not
   reveal the key. Empty with secrets.existingSecret: the chart does not
   render that Secret, and the operator restarts the pods.
   ================================================================ */}}
{{- define "agenta.supertokensApiKeyChecksum" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $secrets := default dict $values.secrets -}}
{{- if not $secrets.existingSecret -}}
{{- include (print .Template.BasePath "/secrets.yaml") . | sha256sum -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Network policies.

   agenta.networkPolicy.callers is the table of who connects to whom
   inside the release, and the only copy of it: per target the
   component, the port, the chart value that sets the port and the
   components that call it. Every row gets an ingress policy that admits
   its callers. The egress policies allow the targets that name the
   services pods or the runner pods as a caller. A target that the chart
   does not deploy has no row.

   `sources` names the networkPolicy value whose entries the row admits
   next to its callers. A row with `sources: ingressControllerFrom` is a
   port that the Ingress serves: it stays open until that value is set.

   A change that adds a call between two pods adds the caller here.
   ================================================================ */}}
{{- define "agenta.networkPolicy.callers" -}}
{{- if eq (include "agenta.redisVolatile.enabled" .) "true" }}
redis-volatile:
  component: redis-volatile
  port: {{ include "agenta.redisVolatile.port" . }}
  portValue: redisVolatile.port
  {{- /* alembic: two migrations take a lock. */}}
  callers: [api, worker-queues, worker-streams, alembic]
  sources: extraIngressFrom
{{- end }}
{{- if eq (include "agenta.redisDurable.enabled" .) "true" }}
redis-durable:
  component: redis-durable
  port: {{ include "agenta.redisDurable.port" . }}
  portValue: redisDurable.port
  callers: [api, worker-queues, worker-streams]
  sources: extraIngressFrom
{{- end }}
{{- if eq (include "agenta.seaweedfs.enabled" .) "true" }}
seaweedfs:
  component: seaweedfs
  port: {{ include "agenta.seaweedfs.port" . }}
  portValue: store.seaweedfs.port
  callers: [api, worker-queues, worker-streams, runner]
  sources: extraIngressFrom
{{- end }}
{{- if eq (include "agenta.supertokens.enabled" .) "true" }}
supertokens:
  component: supertokens
  port: {{ include "agenta.supertokens.port" . }}
  portValue: supertokens.port
  callers: [api, test-connection]
{{- end }}
{{- if eq (include "agenta.agentRunner.enabled" .) "true" }}
runner:
  component: runner
  port: {{ include "agenta.agentRunner.port" . }}
  portValue: agentRunner.port
  callers: [services, api, worker-queues]
{{- end }}
{{- if eq (include "agenta.services.enabled" .) "true" }}
services:
  component: services
  port: {{ include "agenta.services.port" . }}
  portValue: services.port
  callers: [api, worker-queues, worker-streams]
  sources: ingressControllerFrom
{{- end }}
{{- if eq (include "agenta.api.enabled" .) "true" }}
api:
  component: api
  port: {{ include "agenta.api.port" . }}
  portValue: api.port
  {{- /* seaweedfs: it reads the signing keys of the store tokens. */}}
  callers: [services, runner, web-mobile, seaweedfs, test-connection]
  sources: ingressControllerFrom
api-private:
  component: api
  port: {{ include "agenta.api.privatePort" . }}
  portValue: api.privatePort
  callers: [cron]
{{- end }}
web-mobile:
  component: web-mobile
  port: {{ include "agenta.webMobile.port" . }}
  portValue: webMobile.port
  callers: [test-connection]
  sources: ingressControllerFrom
{{- end }}

{{- /* A NetworkPolicy peer for the pods of one component. A podSelector with no
       namespaceSelector means "this namespace only".
       Arguments: root (the chart context), component. */ -}}
{{- define "agenta.networkPolicy.peer" -}}
- podSelector:
    matchLabels:
      {{- include "agenta.selectorLabels" .root | nindent 6 }}
      app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- /* The egress rules for the cluster's name server when networkPolicy.egress.dnsRules
       is not set. */ -}}
{{- define "agenta.networkPolicy.defaultDnsRules" -}}
- to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchExpressions:
          - key: k8s-app
            operator: In
            values: [kube-dns, node-local-dns]
  ports:
    - port: 53
      protocol: UDP
    - port: 53
      protocol: TCP
{{- end }}

{{- /* The ranges that the internet rule of the egress policies always leaves out
       (networkPolicy.egress.extraBlockedCidrs adds to them): the IPv4 list
       of services/runner/src/tools/outbound_blocked_ranges.json, which the runner's
       outbound address guard uses, and a platform address on Azure. A chart cannot read a
       file outside its directory, so tests/test_network_policy.py compares the two lists. */ -}}
{{- define "agenta.networkPolicy.defaultBlockedCidrs" -}}
- 0.0.0.0/8
- 10.0.0.0/8
- 100.64.0.0/10
- 127.0.0.0/8
- 169.254.0.0/16
- 172.16.0.0/12
- 192.0.0.0/24
- 192.0.2.0/24
- 192.168.0.0/16
- 198.18.0.0/15
- 198.51.100.0/24
- 203.0.113.0/24
- 224.0.0.0/3
- 168.63.129.16/32
{{- end }}

{{- /* "true" when the services pod gets an internal API address, else "false". This reads the
       same sources in the same order as the env list in services-deployment.yaml, and the last
       entry wins: agenta.servicesCommonEnv, services.env, services.extraEnv. It reads the first
       list before agenta.secretAccess.filter, which drops the entry of this name only when
       services.env or services.extraEnv sets it too.
       Only a literal value counts: the render cannot see what a valueFrom entry resolves to. */ -}}
{{- define "agenta.services.hasApiInternalUrl" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $services := default dict $values.services -}}
{{- $url := "" -}}
{{- range (include "agenta.servicesCommonEnv" . | fromYamlArray) -}}
{{- if eq .name "AGENTA_API_INTERNAL_URL" -}}
{{- $url = .value -}}
{{- end -}}
{{- end -}}
{{- if hasKey (default dict $services.env) "AGENTA_API_INTERNAL_URL" -}}
{{- $url = get $services.env "AGENTA_API_INTERNAL_URL" -}}
{{- end -}}
{{- range $services.extraEnv -}}
{{- if eq .name "AGENTA_API_INTERNAL_URL" -}}
{{- $url = .value -}}
{{- end -}}
{{- end -}}
{{- if trim (default "" $url | toString) -}}true{{- else -}}false{{- end -}}
{{- end }}
