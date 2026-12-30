{{/* ================================================================
   Validations live here and are invoked from a template that always
   renders (currently `secrets.yaml` and `postgresql-auth-secret.yaml`).
   Each validator `fail`s with a message that points at the offending
   key and includes a fix, so the operator doesn't have to read the
   chart source to know what's wrong.
   ================================================================ */}}

{{/* ================================================================
   Validate pgauth secret configuration.
   When a user provides secrets.existingSecret AND the bundled
   PostgreSQL is enabled, Bitnami must be pointed at the user's
   secret (since the chart-managed pgauth secret is not created).
   We detect the chart default by checking whether the raw values
   string still contains the literal `{{` (the unrendered tpl
   expression from values.yaml — Helm does not tpl-render values
   itself; Bitnami renders it at install time, so when read here
   the value is still the literal template).
   ================================================================ */}}
{{- define "agenta.validatePgauthSecret" -}}
{{- $secrets := default dict .Values.secrets -}}
{{- $global := default dict .Values.global -}}
{{- $pg := default dict $global.postgresql -}}
{{- $auth := default dict $pg.auth -}}
{{- $existing := default "" $auth.existingSecret -}}
{{- $isDefault := or (eq $existing "") (hasPrefix "{{" $existing) -}}
{{- if and (eq (include "agenta.postgresql.enabled" .) "true") $secrets.existingSecret $isDefault }}
{{- fail `

CONFIGURATION ERROR: secrets.existingSecret is set but global.postgresql.auth.existingSecret
still has its default value.

When using a pre-created Secret with the bundled PostgreSQL, you must also tell the Bitnami
PostgreSQL subchart which Secret to read the password from. Set:

  global.postgresql.auth.existingSecret: "<your-secret-name>"

For example:

  helm install agenta hosting/kubernetes/helm \
    -f hosting/kubernetes/oss/.values.oss.yaml \
    --set secrets.existingSecret=my-secret \
    --set global.postgresql.auth.existingSecret=my-secret

The Secret must contain a key named POSTGRES_PASSWORD.
` }}
{{- end }}
{{- /* With password files, the subchart mounts every key of its Secret into the database pod. */}}
{{- /* The name in the order of the subchart: the global value, then its own. */}}
{{- $databaseSecret := tpl (default (dig "auth" "existingSecret" "" (default dict .Values.postgresql)) $auth.existingSecret | default "" | toString) . }}
{{- $sharedWithDatabase := has $databaseSecret (list (include "agenta.secretName" .) (include "agenta.adminKeySecretName" .)) }}
{{- if and (eq (include "agenta.postgresql.enabled" .) "true") $sharedWithDatabase (dig "auth" "usePasswordFiles" false (default dict .Values.postgresql)) }}
{{- fail "\n\nCONFIGURATION ERROR: postgresql.auth.usePasswordFiles is on, and the bundled PostgreSQL uses a Secret that holds other keys of Agenta. The database pod would mount every key of that Secret. Set postgresql.auth.usePasswordFiles=false, so that it reads only POSTGRES_PASSWORD. This restarts the database once. Or create a Secret that holds only POSTGRES_PASSWORD and name it in global.postgresql.auth.existingSecret.\n" }}
{{- end }}
{{- end }}

{{/* ================================================================
   Validate that the three public URLs the app surfaces in pods
   (AGENTA_WEB_URL / AGENTA_API_URL / AGENTA_SERVICES_URL) will be
   non-empty at runtime. Empty values silently break OAuth redirects,
   email links, CORS allow-lists, and any absolute-URL builder.

   The helper `agenta.{web,api,services}UrlEffective` already derives
   the URLs from `ingress.host` when ingress is enabled. We fail if ANY
   of the three resolves to empty — both the common case (ingress
   disabled and none of agenta.webUrl/apiUrl/servicesUrl set) and
   partial misconfigurations (e.g. only one or two of the URLs set
   with ingress disabled). Fail fast rather than letting the app start
   broken.
   ================================================================ */}}
{{- define "agenta.validatePublicUrls" -}}
{{- $web := include "agenta.webUrlEffective" . -}}
{{- $api := include "agenta.apiUrlEffective" . -}}
{{- $svc := include "agenta.servicesUrlEffective" . -}}
{{- if or (eq $web "") (eq $api "") (eq $svc "") }}
{{- fail `

CONFIGURATION ERROR: AGENTA_WEB_URL / AGENTA_API_URL / AGENTA_SERVICES_URL would be empty.

The chart derives these from ingress.host when ingress.enabled=true. Either:

  1. Enable ingress and set a host:

       ingress:
         enabled: true
         host: agenta.example.com
         # tls is optional and is a list, in the shape the Ingress spec uses.
         # Any non-empty list also switches the derived URLs to https.
         tls:
           - hosts:
               - agenta.example.com
             secretName: agenta-tls

  2. Or set the three URLs explicitly:

       agenta:
         webUrl:      "https://agenta.example.com"
         apiUrl:      "https://agenta.example.com/api"
         servicesUrl: "https://agenta.example.com/services"

Empty URLs would silently break OAuth redirects, email links, CORS, and any
absolute-URL builder in the app.
` }}
{{- end }}
{{- end }}

{{/* ================================================================
   A public object-store route hands credentials and signed requests to
   clients outside the cluster. Require the URL advertised to those
   clients to use HTTPS. TLS may be configured through spec.tls or
   controller-specific annotations, so validate the advertised URL
   rather than prescribing one Ingress controller's configuration.
   ================================================================ */}}
{{- define "agenta.validateSeaweedfsIngress" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $store := default dict $values.store -}}
{{- $seaweedfs := default dict $store.seaweedfs -}}
{{- $ingress := default dict $seaweedfs.ingress -}}
{{- if and (eq (include "agenta.store.enabled" .) "true") (eq (include "agenta.seaweedfs.enabled" .) "true") $ingress.enabled -}}
{{- $endpoint := default "" $store.endpointUrl -}}
{{- if not (hasPrefix "https://" $endpoint) -}}
{{- fail `

CONFIGURATION ERROR: a public SeaweedFS ingress requires an HTTPS store.endpointUrl.

Set store.endpointUrl to the public HTTPS URL and configure TLS through
store.seaweedfs.ingress.tls or your Ingress controller's annotations. For example:

  store:
    endpointUrl: "https://store.example.com"
    seaweedfs:
      ingress:
        enabled: true
        host: store.example.com
        tls:
          - hosts: [store.example.com]
            secretName: agenta-store-tls
` -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Validate that the canonical app secrets are provided when the chart
   is creating the Secret itself (i.e. secrets.existingSecret is unset).
   Without this guard the chart renders, the pods start, and the app
   crashes on first request because required credentials are empty.

   Also rejects the literal placeholder "replace-me" shipped in
   values.yaml's defaults for cryptKey/servicesInternalKey/runnerToken — otherwise
   a stock `helm install` with no overrides silently deploys with a
   publicly-known secret instead of failing.

   When the user opts into secrets.existingSecret they're declaring
   "I'll populate these myself" — we trust that and skip the check.
   agentRunner.auth.tokenSecretRef is a separate escape hatch for just
   the runner token: if set, the runner reads its token from the
   operator's own Secret and agenta.runnerToken is not required.
   supertokens.apiKey is required when the chart runs the bundled
   SuperTokens core.
   ================================================================ */}}
{{- define "agenta.validateRequiredSecrets" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $secrets := default dict .Values.secrets -}}
{{- $agenta := default dict $values.agenta -}}
{{- $postgres := default dict $values.postgres -}}
{{- $postgresql := default dict $values.postgresql -}}
{{- $postgresqlExternal := default dict $postgresql.external -}}
{{- $agentRunner := default dict $values.agentRunner -}}
{{- $runnerAuth := default dict $agentRunner.auth -}}
{{- $supertokens := default dict $values.supertokens -}}
{{- $placeholder := "replace-me" -}}
{{- if not $secrets.existingSecret -}}
{{- $missing := list -}}
{{- if or (not $agenta.adminKey) (eq $agenta.adminKey $placeholder) -}}{{- $missing = append $missing "agenta.adminKey" -}}{{- end -}}
{{- if or (not $agenta.maintenanceKey) (eq $agenta.maintenanceKey $placeholder) -}}{{- $missing = append $missing "agenta.maintenanceKey" -}}{{- end -}}
{{- if or (not $agenta.secretTokenKey) (eq $agenta.secretTokenKey $placeholder) -}}{{- $missing = append $missing "agenta.secretTokenKey" -}}{{- end -}}
{{- if or (not $agenta.cryptKey) (eq $agenta.cryptKey $placeholder) -}}{{- $missing = append $missing "agenta.cryptKey" -}}{{- end -}}
{{- if or (not $agenta.servicesInternalKey) (eq $agenta.servicesInternalKey $placeholder) -}}{{- $missing = append $missing "agenta.servicesInternalKey" -}}{{- end -}}
{{- if and (include "agenta.agentRunner.url" .) (not $runnerAuth.tokenSecretRef) -}}
{{- if or (not $agenta.runnerToken) (eq $agenta.runnerToken $placeholder) -}}{{- $missing = append $missing "agenta.runnerToken" -}}{{- end -}}
{{- end -}}
{{- if eq (include "agenta.supertokens.enabled" .) "true" -}}
{{- if or (not $supertokens.apiKey) (eq ($supertokens.apiKey | toString) $placeholder) -}}{{- $missing = append $missing "supertokens.apiKey" -}}{{- end -}}
{{- end -}}
{{- /* postgres.password is required unless the operator supplied full
       external URIs for all three databases (core, tracing, supertokens),
       in which case credentials live inside the URIs themselves and
       POSTGRES_PASSWORD is never substituted. */ -}}
{{- $uriCore := or $postgresqlExternal.uriCore $postgres.uriCore -}}
{{- $uriTracing := or $postgresqlExternal.uriTracing $postgres.uriTracing -}}
{{- $uriSupertokens := or $postgresqlExternal.uriSupertokens $postgres.uriSupertokens -}}
{{- $allUrisProvided := and $uriCore $uriTracing $uriSupertokens -}}
{{- $postgresPasswordRequired := or (eq (include "agenta.postgresql.enabled" .) "true") (not $allUrisProvided) -}}
{{- if and $postgresPasswordRequired (not $postgres.password) -}}
{{- $missing = append $missing "postgres.password" -}}
{{- end -}}
{{- if $missing -}}
{{- fail (printf `

CONFIGURATION ERROR: required secret(s) missing or still set to the placeholder "replace-me": %s

Generate real values and set them in your values file:

  openssl rand -hex 32   # run once per secret

  agenta:
    adminKey:    "<32+ random bytes hex>"
    maintenanceKey: "<32+ random bytes hex>"
    secretTokenKey: "<32+ random bytes hex>"
    cryptKey:    "<32+ random bytes hex>"
    servicesInternalKey: "<32+ random bytes hex>"
    runnerToken: "<32+ random bytes hex>"
  postgres:
    password: "<your-postgres-password>"
  supertokens:
    apiKey:      "<32+ random bytes hex>"   # with the bundled SuperTokens core

Or pass them on the command line:

  helm install agenta hosting/kubernetes/helm \
    --set agenta.adminKey=$(openssl rand -hex 32) \
    --set agenta.maintenanceKey=$(openssl rand -hex 32) \
    --set agenta.secretTokenKey=$(openssl rand -hex 32) \
    --set agenta.cryptKey=$(openssl rand -hex 32) \
    --set agenta.servicesInternalKey=$(openssl rand -hex 32) \
    --set agenta.runnerToken=$(openssl rand -hex 32) \
    --set postgres.password=<your-postgres-password> \
    --set supertokens.apiKey=$(openssl rand -hex 32)

Or provide a pre-created Kubernetes Secret and point the chart at it:

  secrets:
    existingSecret: my-agenta-secret
    existingAdminKeySecret: my-agenta-admin-key   # holds AGENTA_ADMIN_KEY only

The Secret must contain keys: AGENTA_MAINTENANCE_KEY, AGENTA_SECRET_TOKEN_KEY, AGENTA_CRYPT_KEY, AGENTA_SERVICES_INTERNAL_KEY, AGENTA_RUNNER_TOKEN, POSTGRES_PASSWORD, and SUPERTOKENS_API_KEY with the bundled SuperTokens core.

agenta.runnerToken alone can also be satisfied by pointing the runner at your own Secret:

  agentRunner:
    auth:
      tokenSecretRef:
        name: my-runner-token-secret
        key: token
` (join ", " $missing)) -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Validate that redisDurable.persistence.enabled isn't being toggled
   on an upgrade. StatefulSet volumeClaimTemplates are immutable
   post-create; flipping the toggle would make `helm upgrade` fail
   with a confusing "forbidden: updates to statefulset spec" error.
   Fail fast at template time with a clear message instead.
   ================================================================ */}}
{{- define "agenta.validateRedisDurablePersistenceToggle" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $rd := default dict $values.redisDurable -}}
{{- $persistence := default dict $rd.persistence -}}
{{- $desiredEnabled := true -}}
{{- if hasKey $persistence "enabled" -}}
{{- $desiredEnabled = $persistence.enabled -}}
{{- end -}}
{{- /* lookup is empty during `helm template` and on first install — skip
       the check there. Only enforce when an existing StatefulSet is found. */ -}}
{{- $name := printf "%s-redis-durable" (include "agenta.fullname" .) -}}
{{- $existing := lookup "apps/v1" "StatefulSet" .Release.Namespace $name -}}
{{- if $existing -}}
{{- $existingVCT := default (list) (default dict $existing.spec).volumeClaimTemplates -}}
{{- $existingHasPersistence := gt (len $existingVCT) 0 -}}
{{- if ne $existingHasPersistence $desiredEnabled -}}
{{- fail (printf `

CONFIGURATION ERROR: redisDurable.persistence.enabled is being toggled from %v to %v on an existing release.

StatefulSet volumeClaimTemplates are immutable after creation. Toggling persistence
requires recreating the StatefulSet:

  1. Back up any data you want to keep:
       kubectl -n %s exec %s-0 -c redis -- redis-cli SAVE
       kubectl -n %s cp %s-0:/data ./redis-durable-backup

  2. Delete the StatefulSet (PVCs are retained):
       kubectl -n %s delete statefulset %s

  3. Re-run helm upgrade.

If you didn't intend to toggle persistence, restore the previous value of
redisDurable.persistence.enabled in your values file (was: %v).
` $existingHasPersistence $desiredEnabled .Release.Namespace $name .Release.Namespace $name .Release.Namespace $name $existingHasPersistence) -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Validate the Alembic hook phase. A typo would silently fall back to
   "post", so an operator who asked for "pre" would keep the behavior
   they tried to change and never learn why.
   ================================================================ */}}
{{- define "agenta.validateAlembicHookPhase" -}}
{{- $phase := include "agenta.alembic.hookPhase" . -}}
{{- if not (has $phase (list "post" "pre")) -}}
{{- fail (printf `

CONFIGURATION ERROR: alembic.hookPhase=%q is not a valid phase.

Allowed values:

  post   (default) run the migrations after the release is applied. Required with
         the bundled PostgreSQL, which does not exist yet at pre-install time.
  pre              run the migrations before the app pods start. Use this with an
         external database (postgresql.enabled=false).
` $phase) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   `agenta.authKey` and its older name `secrets.agentaAuthKey` are gone.
   The values schema refuses an unknown name without saying what to do,
   so it accepts these, and the refusal is here. The message never holds
   the value.
   ================================================================ */}}
{{- define "agenta.validateRemovedAuthKey" -}}
{{- $values := dict "agenta.authKey" (default dict .Values.agenta).authKey "secrets.agentaAuthKey" (default dict .Values.secrets).agentaAuthKey -}}
{{- $found := list -}}
{{- range $path, $value := $values -}}
{{- if not (or (kindIs "invalid" $value) (eq (toString $value) "")) -}}{{- $found = append $found $path -}}{{- end -}}
{{- end -}}
{{- if $found -}}
{{- fail (printf `

CONFIGURATION ERROR: Agenta no longer uses the auth key, but it is set in %s.

Delete it from your values file.

If it is not in your values file, it comes from the saved values of the release. Keep
--reuse-values and add this to the helm upgrade command, to replace the saved value:

  --set %s=

Scripts that sent the key must call the private port of the API with AGENTA_ADMIN_KEY or
AGENTA_MAINTENANCE_KEY.
` (join " and " $found) (join "= --set " $found)) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   `<workload>.pdb.protectSingleton` is gone. It rendered
   `minAvailable: 1` over a single pod, a budget that permits no
   voluntary disruption at all, so the platform could not drain that
   node. A removed key is accepted in silence by the values schema,
   which would turn the removal into a quiet behaviour change on
   upgrade, so say it out loud instead.
   ================================================================ */}}
{{- define "agenta.validateRemovedPdbProtectSingleton" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $offenders := list -}}
{{- range $wl := include "agenta.workloads" . | fromYamlArray -}}
{{- $node := $values -}}
{{- range splitList "." $wl.key }}{{- $node = default dict (get $node .) }}{{- end -}}
{{- if hasKey (default dict $node.pdb) "protectSingleton" -}}
{{- $offenders = append $offenders (printf "%s.pdb.protectSingleton" $wl.key) -}}
{{- end -}}
{{- end -}}
{{- if $offenders -}}
{{- fail (printf `

CONFIGURATION ERROR: %s is set, and the chart no longer reads it.

protectSingleton rendered minAvailable 1 over a single pod. That budget allows zero voluntary
disruptions, so the platform cannot drain the node, warns for the whole grace period, and
evicts the pod at the end of it anyway. Every workload now gets maxUnavailable 1.

Remove the key. If you do want the node drain refused for the grace period, ask for that shape
by name:

  <workload>.pdb.minAvailable: 1
` (join ", " $offenders)) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   A local sandbox is a process inside the runner pod that started
   it. A second runner pod cannot reach it, so the local provider
   runs exactly one runner pod.
   ================================================================ */}}
{{- define "agenta.validateRunnerReplicas" -}}
{{- $replicas := int (include "agenta.agentRunner.replicas" .) -}}
{{- if and (eq (include "agenta.agentRunner.enabled" .) "true") (eq (include "agenta.agentRunner.localProviderEnabled" .) "true") (gt $replicas 1) -}}
{{- fail (printf `

CONFIGURATION ERROR: agentRunner.replicas=%d, but agentRunner.providers.enabled lists "local".

A local sandbox runs inside the runner pod that started it, and no other runner pod can reach
it. With the local provider, keep one runner:

  agentRunner.replicas: 1

To run more than one runner, enable only remote sandbox providers:

  agentRunner.providers.enabled: [daytona]
  agentRunner.providers.default: daytona
` $replicas) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   The same reason forbids a rolling update with the local provider:
   the surge pod would run beside the old one. A strategy without a
   type is a RollingUpdate to Kubernetes.
   ================================================================ */}}
{{- define "agenta.validateRunnerStrategy" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- $type := default "RollingUpdate" (default dict $runner.strategy).type -}}
{{- if and (eq (include "agenta.agentRunner.enabled" .) "true") (eq (include "agenta.agentRunner.localProviderEnabled" .) "true") $runner.strategy (ne $type "Recreate") -}}
{{- fail (printf `

CONFIGURATION ERROR: agentRunner.strategy is %q, but agentRunner.providers.enabled lists "local".

A rolling update starts the new runner pod beside the old one, and a local sandbox runs inside
the pod that started it. With the local provider, remove agentRunner.strategy (the chart then
uses Recreate) or set:

  agentRunner.strategy:
    type: Recreate
` $type) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   The chart owns four runner variables, and an entry in agentRunner.env
   or agentRunner.extraEnv (which comes last and wins in the kubelet)
   would replace any of them, so refuse them there.
   AGENTA_RUNNER_REPLICA_ID: the api binds each turn to one replica id
   and refuses beats from any other id. A fixed value gives every pod
   one id, the surge pod of a rolling update too, and pods that share
   an id can take the same turn. The pod name is the only id.
   AGENTA_RUNNER_SHUTDOWN_WAIT_SECONDS: the wait must end inside the
   grace period, which agenta.validateRunnerShutdownWait checks on
   agentRunner.shutdownWaitSeconds.
   AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS and
   AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER: agenta.validateRunnerReplicas
   and agenta.validateRunnerStrategy read agentRunner.providers to keep
   the local provider on one pod. An override would run local sandboxes
   on pods those checks allowed for remote providers only.
   ================================================================ */}}
{{- define "agenta.validateRunnerChartOwnedEnv" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- $env := default dict $runner.env -}}
{{- $fixes := dict -}}
{{- $_ := set $fixes "AGENTA_RUNNER_REPLICA_ID" `The api binds each turn to the runner pod that runs it, by replica id, so every pod needs its own
id. A fixed value gives every pod the same id, including the new pod that a rolling update starts
beside the old one. The chart always sets the id to the pod name.` -}}
{{- $_ = set $fixes "AGENTA_RUNNER_SHUTDOWN_WAIT_SECONDS" `The wait must end inside the runner's grace period. The chart checks agentRunner.shutdownWaitSeconds
against that limit, so set the wait there:

  agentRunner.shutdownWaitSeconds: <seconds>` -}}
{{- $providersFix := `The chart allows more than one runner pod, or a rolling update, only when the runner has no local
sandbox provider, and it checks agentRunner.providers to decide. Set the providers there, so the
check, the runner, Services and the web all use the same value:

  agentRunner.providers.enabled: [<provider>, ...]
  agentRunner.providers.default: <provider>` -}}
{{- $_ = set $fixes "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS" $providersFix -}}
{{- $_ = set $fixes "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER" $providersFix -}}
{{- if eq (include "agenta.agentRunner.enabled" .) "true" -}}
{{- range $name := list "AGENTA_RUNNER_REPLICA_ID" "AGENTA_RUNNER_SHUTDOWN_WAIT_SECONDS" "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS" "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER" -}}
{{- $source := "" -}}
{{- if hasKey $env $name -}}
{{- $source = "agentRunner.env" -}}
{{- end -}}
{{- range $entry := (default list $runner.extraEnv) -}}
{{- if and (kindIs "map" $entry) (eq (toString $entry.name) $name) -}}
{{- $source = "agentRunner.extraEnv" -}}
{{- end -}}
{{- end -}}
{{- if $source -}}
{{- fail (printf `

CONFIGURATION ERROR: %s sets %s, which the chart owns. Remove it from %s.

%s
` $source $name $source (get $fixes $name)) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   The runner's shutdown runs inside the grace period: the preStop
   delay, the wait, then the cancel and the teardown, which take up to
   80 s with the default AGENTA_RUNNER_HARNESS_CANCEL_SETTLE_MS. A wait
   past grace - 100 lets the KILL signal land before the sandboxes are
   deleted, so refuse it. The default wait is grace - 100, so only an
   explicit value can pass the limit.
   ================================================================ */}}
{{- define "agenta.validateRunnerShutdownWait" -}}
{{- $runner := default dict .Values.agentRunner -}}
{{- if and (eq (include "agenta.agentRunner.enabled" .) "true") (not (kindIs "invalid" $runner.shutdownWaitSeconds)) -}}
{{- $wait := int $runner.shutdownWaitSeconds -}}
{{- $grace := int (include "agenta.agentRunner.terminationGracePeriodSeconds" .) -}}
{{- $limit := max 0 (sub $grace 100) -}}
{{- if gt $wait $limit -}}
{{- fail (printf `

CONFIGURATION ERROR: agentRunner.shutdownWaitSeconds=%d is more than
agentRunner.terminationGracePeriodSeconds (%d) minus 100.

After the wait the runner cancels the turns that still run and deletes its sandboxes, which
takes up to 80 seconds, after a 10-second preStop delay. Lower the wait to %d or less, or raise
the grace period:

  agentRunner.terminationGracePeriodSeconds: %d
` $wait $grace $limit (add $wait 100)) -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Validate license value is in the allowed set. Catches typos like
   `agenta.license: enterprise` that would otherwise fall through to
   the OSS code paths and silently disable EE features.
   ================================================================ */}}
{{- define "agenta.validateLicense" -}}
{{- $license := include "agenta.edition" . -}}
{{- if not (has $license (list "oss" "ee")) -}}
{{- fail (printf `

CONFIGURATION ERROR: agenta.license=%q is not a valid edition.

Allowed values: "oss", "ee".
` $license) -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   redisVolatile.external.caCert is accepted by the schema, because the
   schema shares one definition between the two Redis blocks, but only
   redisDurable mounts a CA today. Fail loudly rather than ignore it.
   ================================================================ */}}
{{- define "agenta.validateRedisVolatileCaCert" -}}
{{- $rv := default dict .Values.redisVolatile -}}
{{- $ext := default dict $rv.external -}}
{{- if $ext.caCert }}
{{- fail "redisVolatile.external.caCert is not implemented: the chart mounts a CA for redisDurable only. Put the authority in the cluster trust store, or open an issue if you need it for the cache." }}
{{- end }}
{{- end }}

{{/* ================================================================
   The durable-Redis CA volume projects the key REDIS_DURABLE_CA_CERT
   explicitly, and Kubernetes refuses to mount a Secret volume whose
   named key is absent: every affected pod then fails to start. Two
   combinations produce exactly that, so refuse them at render time
   with the fix in the message.
   ================================================================ */}}
{{- define "agenta.validateRedisDurableCaCert" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $secrets := default dict .Values.secrets -}}
{{- $rd := default dict $values.redisDurable -}}
{{- $ext := default dict $rd.external -}}
{{- $ca := $ext.caCert -}}
{{- if $ca }}
{{- $isPlaceholder := eq ($ca | toString) "from-existing-secret" -}}
{{- if and $isPlaceholder (not $secrets.existingSecret) }}
{{- fail `

CONFIGURATION ERROR: redisDurable.external.caCert is "from-existing-secret" but
secrets.existingSecret is not set.

That placeholder means "the Secret I supply already holds REDIS_DURABLE_CA_CERT".
Without secrets.existingSecret the chart creates the Secret itself and writes no
such key, so the CA volume would reference a key that does not exist and every
pod that talks to the durable Redis would fail to start.

Pick one:

  # the chart owns the Secret: give it the PEM
  redisDurable:
    external:
      caCert: |
        -----BEGIN CERTIFICATE-----
        ...
        -----END CERTIFICATE-----

  # you own the Secret: put REDIS_DURABLE_CA_CERT in it and keep the placeholder
  secrets:
    existingSecret: my-agenta-secret
`}}
{{- end }}
{{- if and (not $isPlaceholder) $secrets.existingSecret }}
{{- fail `

CONFIGURATION ERROR: redisDurable.external.caCert holds a certificate, but
secrets.existingSecret is set.

With secrets.existingSecret the chart creates no Secret, so a PEM given here is
never written anywhere. The CA volume reads REDIS_DURABLE_CA_CERT from your
Secret, and if your Secret does not hold it, every pod that talks to the durable
Redis fails to start.

Put the PEM in your own Secret under the key REDIS_DURABLE_CA_CERT, then set:

  redisDurable:
    external:
      caCert: from-existing-secret
`}}
{{- end }}
{{- end }}
{{- end }}

{{/* ================================================================
   The SuperTokens core reads supertokens.apiKey as API_KEYS and stops at
   startup when the key breaks its rules: at least 20 characters of letters,
   digits, "=" and "-". The API sends the same value, so it must be one key,
   not the core's comma separated list. Fail the render instead, so a bad key
   never reaches a rollout that cannot finish.

   With secrets.existingSecret and the bundled core, the existing Secret must
   hold a non-empty SUPERTOKENS_API_KEY. lookup is empty during `helm template`,
   with --dry-run, and while the Secret does not exist yet, so the check is
   skipped there and only enforced when the Secret is found. The core
   container itself stops at start when the key it gets is empty
   (supertokens-deployment.yaml).

   lookup needs "get" on Secrets. When the identity that runs helm has no such
   permission, lookup does not return empty: Helm stops the whole upgrade with
   a "forbidden" error that a template cannot catch. With
   secrets.lookupEnabled: false the chart does not call lookup for the Secret.
   ================================================================ */}}
{{- define "agenta.validateSupertokensApiKey" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $supertokens := default dict $values.supertokens -}}
{{- $secrets := default dict $values.secrets -}}
{{- /* The pod checks the Secret's key before the core starts; an env entry would replace
       that key after the check. */ -}}
{{- $overrides := hasKey (default dict $supertokens.env) "API_KEYS" -}}
{{- range (default list $supertokens.extraEnv) -}}
{{- if eq (toString .name) "API_KEYS" -}}{{- $overrides = true -}}{{- end -}}
{{- end -}}
{{- if $overrides -}}
{{- fail `

CONFIGURATION ERROR: supertokens.env or supertokens.extraEnv sets API_KEYS.

The core key comes from SUPERTOKENS_API_KEY in the chart Secret, the same value
the API sends. Remove API_KEYS from supertokens.env and supertokens.extraEnv, and
set supertokens.apiKey, or SUPERTOKENS_API_KEY in secrets.existingSecret, instead.
` -}}
{{- end -}}
{{- if and $secrets.existingSecret (ne $secrets.lookupEnabled false) (eq (include "agenta.supertokens.enabled" .) "true") -}}
{{- $existing := lookup "v1" "Secret" .Release.Namespace $secrets.existingSecret -}}
{{- if $existing -}}
{{- $key := index (default dict $existing.data) "SUPERTOKENS_API_KEY" | default "" | b64dec -}}
{{- if not (regexMatch "^[A-Za-z0-9=-]{20,}$" $key) -}}
{{- fail (printf `

CONFIGURATION ERROR: the Secret %s has no valid SUPERTOKENS_API_KEY.

The bundled SuperTokens core reads this key as API_KEYS and does not start
without a valid one. Put a key of at least 20 characters, with only letters,
digits, "=" and "-", in the Secret and run helm upgrade again. For example:

  (umask 077; printf '{"data":{"SUPERTOKENS_API_KEY":"%%s"}}' \
    "$(openssl rand -hex 32 | tr -d '\n' | base64 | tr -d '\n')" > st-key-patch.json)
  kubectl -n %s patch secret %s --type merge --patch-file st-key-patch.json
  rm st-key-patch.json
` $secrets.existingSecret .Release.Namespace $secrets.existingSecret) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and $supertokens.apiKey (not $secrets.existingSecret) -}}
{{- if not (regexMatch "^[A-Za-z0-9=-]{20,}$" ($supertokens.apiKey | toString)) -}}
{{- fail `

CONFIGURATION ERROR: supertokens.apiKey is not a valid SuperTokens core API key.

The core rejects the key and does not start. Use one key of at least 20
characters, with only letters, digits, "=" and "-". To generate one:

  openssl rand -hex 32
` -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   agenta.sandboxRequired makes an install strict: the chart renders
   AGENTA_UNSANDBOXED_CODE_ALLOWED=false into every container that
   reads it, and refuses agenta.unsandboxedCodeAllowed: true next to
   it. The chart owns the variable in both modes: an env or extraEnv
   entry of the same name on a component would give that container a
   value the other containers do not see, so refuse it.
   ================================================================ */}}
{{- define "agenta.validateUnsandboxedCode" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $agenta := default dict $values.agenta -}}
{{- $name := "AGENTA_UNSANDBOXED_CODE_ALLOWED" -}}
{{- range $key := list "sandboxRequired" "unsandboxedCodeAllowed" -}}
{{- $value := get $agenta $key -}}
{{- if and (hasKey $agenta $key) (not (kindIs "invalid" $value)) (not (kindIs "bool" $value)) -}}
{{- fail (printf `

CONFIGURATION ERROR: agenta.%s must be true or false (a boolean), not %s.
` $key (toJson $value)) -}}
{{- end -}}
{{- end -}}
{{- if and (include "agenta.sandboxRequired" .) (eq (toString $agenta.unsandboxedCodeAllowed) "true") -}}
{{- fail `

CONFIGURATION ERROR: agenta.unsandboxedCodeAllowed is true with agenta.sandboxRequired: true.

agenta.sandboxRequired makes user code (code evaluators and agent commands) run only in a
sandbox. Remove agenta.unsandboxedCodeAllowed and run that code in Daytona:

  agenta.services.code.sandboxRunner: daytona
  agentRunner.providers.enabled: [daytona]
  agentRunner.providers.default: daytona
` -}}
{{- end -}}
{{- $source := include "agenta.sourceOfEnvEntry" (dict "values" $values "name" $name) -}}
{{- if $source -}}
{{- fail (printf `

CONFIGURATION ERROR: %s sets %s, which the chart owns. Remove it from %s.

Every container must see the same value. Set it once, with
agenta.unsandboxedCodeAllowed or agenta.sandboxRequired.
` $source $name $source) -}}
{{- end -}}
{{- end }}

{{/* The first env or extraEnv of a values section that has an entry with this name, for
     example "web.extraEnv". Empty when no section has one. */}}
{{- define "agenta.sourceOfEnvEntry" -}}
{{- $name := .name -}}
{{- $source := "" -}}
{{- range $section, $settings := .values -}}
{{- if and (not $source) (kindIs "map" $settings) -}}
{{- if and (kindIs "map" $settings.env) (hasKey $settings.env $name) -}}
{{- $source = printf "%s.env" $section -}}
{{- end -}}
{{- if kindIs "slice" $settings.extraEnv -}}
{{- range $entry := $settings.extraEnv -}}
{{- if and (kindIs "map" $entry) (eq (toString $entry.name) $name) -}}
{{- $source = printf "%s.extraEnv" $section -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- $source -}}
{{- end }}

{{/* "true" when the argument is a port number in plain digits, else "false". */}}
{{- define "agenta.isPortNumber" -}}
{{- $port := toString . -}}
{{- and (regexMatch "^[1-9][0-9]{0,4}$" $port) (le (int $port) 65535) -}}
{{- end }}

{{/* ================================================================
   The api's private port (admin and maintenance routes).

   - The private port must differ from the public port. With equal values
     the api would treat every request as a private-port request and
     answer 404 to all public traffic.
   - With secrets.existingSecret, the admin key comes from a Secret of its
     own, named by secrets.existingAdminKeySecret.
   - The ingress values must not name the private Service.
   - AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED is for test stacks
     (CI, previews, local development). It serves the admin and maintenance
     routes on the port that the Ingress exposes, so the chart refuses it.
   - The two inline keys need 32 characters and values that no other key
     uses, as the api itself requires at start.
   ================================================================ */}}
{{- define "agenta.validatePrivatePort" -}}
{{- $secrets := default dict .Values.secrets -}}
{{- $api := default dict .Values.api -}}
{{- if ne (include "agenta.isPortNumber" (include "agenta.api.privatePort" .)) "true" -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: api.privatePort (%s) must be a port number.\n" (include "agenta.api.privatePort" .)) -}}
{{- end -}}
{{- /* The manifests hold api.port without quotes, so compare what YAML reads there. For
       example, "8001 " with a space at the end is the port 8001. */ -}}
{{- $publicPort := (printf "port: %s" (include "agenta.api.port" .) | fromYaml).port | toString -}}
{{- if eq (include "agenta.api.privatePort" .) $publicPort -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: api.privatePort (%s) must differ from api.port. The private port serves the admin and maintenance routes and must not be the port that the Ingress exposes.\n" (include "agenta.api.privatePort" .)) -}}
{{- end -}}
{{- /* No Ingress of the chart may route to the private port. The ingress values take
       raw backends and annotations, so refuse values that name its Service. */ -}}
{{- $privateService := printf "%s-api-private" (include "agenta.fullname" .) -}}
{{- $storeIngress := default dict (default dict (default dict .Values.store).seaweedfs).ingress -}}
{{- if or (contains $privateService (toYaml (default dict .Values.ingress))) (contains $privateService (toYaml $storeIngress)) -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: the ingress values name the Service %s. That Service is the api's private port (admin and maintenance routes) and must not be reachable through an Ingress. Reach it with kubectl port-forward.\n" $privateService) -}}
{{- end -}}
{{- if and $secrets.existingAdminKeySecret (not $secrets.existingSecret) -}}
{{- fail "\n\nCONFIGURATION ERROR: secrets.existingAdminKeySecret is read only with secrets.existingSecret. Without it the chart creates the admin key Secret from agenta.adminKey. Remove secrets.existingAdminKeySecret, or set secrets.existingSecret too.\n" -}}
{{- end -}}
{{- if and $secrets.existingSecret (not $secrets.existingAdminKeySecret) -}}
{{- fail "\n\nCONFIGURATION ERROR: secrets.existingAdminKeySecret is required with secrets.existingSecret. Create a Secret of its own with the key AGENTA_ADMIN_KEY (openssl rand -hex 32) and name it here. Keep the admin key out of the shared Secret, so that only the api reads it.\n" -}}
{{- end -}}
{{- if and $secrets.existingSecret (eq ($secrets.existingAdminKeySecret | toString) ($secrets.existingSecret | toString)) -}}
{{- fail "\n\nCONFIGURATION ERROR: secrets.existingAdminKeySecret must not be the Secret that secrets.existingSecret names. Every workload reads that Secret; the admin key needs a Secret that only the api reads.\n" -}}
{{- end -}}
{{- /* Inline keys: the api refuses to start with a short or reused value, so fail the
       render first. With secrets.existingSecret the chart cannot see the values. */ -}}
{{- if not $secrets.existingSecret -}}
{{- /* agenta.values also maps the deprecated value paths of the older keys. */ -}}
{{- $agenta := default dict (include "agenta.values" . | fromYaml).agenta -}}
{{- $others := dict "agenta.cryptKey" $agenta.cryptKey "agenta.servicesInternalKey" $agenta.servicesInternalKey "agenta.runnerToken" $agenta.runnerToken -}}
{{- range $name := list "agenta.adminKey" "agenta.maintenanceKey" "agenta.secretTokenKey" -}}
  {{- $value := get $agenta (trimPrefix "agenta." $name) | toString -}}
  {{- if ne $value (trim $value) -}}
  {{- fail (printf "\n\nCONFIGURATION ERROR: %s must not start or end with white space.\n" $name) -}}
  {{- end -}}
  {{- if lt (len $value) 32 -}}
  {{- fail (printf "\n\nCONFIGURATION ERROR: %s must have at least 32 characters. Create it with: openssl rand -hex 32\n" $name) -}}
  {{- end -}}
  {{- range $otherName, $otherValue := $others -}}
    {{- if eq $value ($otherValue | toString) -}}
    {{- fail (printf "\n\nCONFIGURATION ERROR: %s must not have the value of %s. Create a new value with: openssl rand -hex 32\n" $name $otherName) -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- if eq ($agenta.adminKey | toString) ($agenta.maintenanceKey | toString) -}}
{{- fail "\n\nCONFIGURATION ERROR: agenta.adminKey and agenta.maintenanceKey must be different values. Create each with: openssl rand -hex 32\n" -}}
{{- end -}}
{{- range $name := list "adminKey" "maintenanceKey" -}}
  {{- if eq ($agenta.secretTokenKey | toString) (get $agenta $name | toString) -}}
  {{- fail (printf "\n\nCONFIGURATION ERROR: agenta.secretTokenKey must not have the value of agenta.%s. Create a new value with: openssl rand -hex 32\n" $name) -}}
  {{- end -}}
{{- end -}}
{{- end -}}
{{- range $map := list "llmProviders" "oauth" -}}
  {{- range $name := list "AGENTA_ADMIN_KEY" "AGENTA_MAINTENANCE_KEY" "AGENTA_SECRET_TOKEN_KEY" -}}
    {{- if hasKey (default dict (get $secrets $map)) $name -}}
      {{- fail (printf "\n\nCONFIGURATION ERROR: %s must not be set in secrets.%s. The chart gives this key only to the workloads that use it.\n" $name $map) -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- /* As plain text the key is readable without access to Secrets, and it can differ
       between the workloads that share it. */ -}}
{{- $source := include "agenta.sourceOfEnvEntry" (dict "values" (include "agenta.values" . | fromYaml) "name" "AGENTA_SECRET_TOKEN_KEY") -}}
{{- if $source -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: AGENTA_SECRET_TOKEN_KEY must not be set in %s. The chart gives this key only to the api and the two workers. Set it with agenta.secretTokenKey, or add it to the Secret that secrets.existingSecret names.\n" $source) -}}
{{- end -}}
{{- /* The chart owns these settings of the api container. An entry in api.env or
       api.extraEnv would override the chart's own. */ -}}
{{- range $name := list "AGENTA_TEST_STACK_ENABLED" "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED" "AGENTA_API_PRIVATE_PORT" "AGENTA_ADMIN_KEY" "AGENTA_MAINTENANCE_KEY" -}}
  {{- $found := hasKey (default dict $api.env) $name -}}
  {{- range $api.extraEnv -}}
    {{- if eq (.name | toString) $name -}}{{- $found = true -}}{{- end -}}
  {{- end -}}
  {{- if $found -}}
  {{- fail (printf "\n\nCONFIGURATION ERROR: %s must not be set in api.env or api.extraEnv. The chart sets the private port and its keys from api.privatePort, agenta.adminKey and agenta.maintenanceKey (or secrets.existingSecret and secrets.existingAdminKeySecret). It keeps AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED off: that setting is for test stacks, because it serves the admin and maintenance routes on the port that the Ingress exposes.\n" $name) -}}
  {{- end -}}
{{- end -}}
{{- end -}}

{{/* ================================================================
   networkPolicy.enabled is the parent switch. egress.enabled and
   ingressControllerFrom stop the render without it. extraIngressFrom does
   not: it has no effect then.

   The egress switch also needs two addresses inside the release. A
   runner outside the release needs the public api address in each run
   request, so the services pod cannot have an internal one. Without an
   internal api address, the services pod calls the api through the
   release's own Ingress, and the policy can block that route.

   Kubernetes reads a policy port without a value as every port. A blank
   port value of a component becomes such a port, so it stops the render.
   ================================================================ */}}
{{- define "agenta.validateNetworkPolicy" -}}
{{- $values := include "agenta.values" . | fromYaml -}}
{{- $networkPolicy := default dict $values.networkPolicy -}}
{{- $services := default dict $values.services -}}
{{- if (default dict $networkPolicy.egress).enabled -}}
{{- if not $networkPolicy.enabled -}}
{{- fail "\n\nCONFIGURATION ERROR: networkPolicy.egress.enabled needs networkPolicy.enabled: true. Set both, or remove networkPolicy.egress.enabled.\n" -}}
{{- end -}}
{{- if eq (include "agenta.services.enabled" .) "true" -}}
{{- $runnerSetting := "" -}}
{{- range $services.extraEnv -}}
{{- if eq .name "AGENTA_RUNNER_INTERNAL_URL" -}}{{- $runnerSetting = "services.extraEnv sets AGENTA_RUNNER_INTERNAL_URL" -}}{{- end -}}
{{- end -}}
{{- if hasKey (default dict $services.env) "AGENTA_RUNNER_INTERNAL_URL" -}}{{- $runnerSetting = "services.env sets AGENTA_RUNNER_INTERNAL_URL" -}}{{- end -}}
{{- if (default dict $values.agentRunner).externalUrl -}}{{- $runnerSetting = "agentRunner.externalUrl is set" -}}{{- end -}}
{{- if $runnerSetting -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: networkPolicy.egress.enabled does not support a runner outside this release, and %s. Such a runner needs the public api address in each run request, so the services pods must call the api through the Ingress, and the egress policy can block that route. Remove networkPolicy.egress.enabled, or use the runner of this chart.\n" $runnerSetting) -}}
{{- end -}}
{{- range $services.extraEnv -}}
{{- if and (eq .name "AGENTA_API_INTERNAL_URL") .valueFrom -}}
{{- fail "\n\nCONFIGURATION ERROR: networkPolicy.egress.enabled needs a literal AGENTA_API_INTERNAL_URL for the services pods, and services.extraEnv reads it with valueFrom. The chart cannot check that value, and an empty one sends the calls through the Ingress. Set a literal value, for example with agenta.apiInternalUrl, and remove the valueFrom entry.\n" -}}
{{- end -}}
{{- end -}}
{{- if ne (include "agenta.services.hasApiInternalUrl" .) "true" -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: networkPolicy.egress.enabled needs an internal api address for the services pods (AGENTA_API_INTERNAL_URL). Without it they call the api through the Ingress, and the egress policy can block that route. Set agenta.apiInternalUrl, for example to http://%s-api:%s.\n" (include "agenta.fullname" .) (include "agenta.api.port" .)) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and $networkPolicy.ingressControllerFrom (not $networkPolicy.enabled) -}}
{{- fail "\n\nCONFIGURATION ERROR: networkPolicy.ingressControllerFrom needs networkPolicy.enabled: true. Set both, or remove networkPolicy.ingressControllerFrom.\n" -}}
{{- end -}}
{{- if $networkPolicy.enabled -}}
{{- range $target := include "agenta.networkPolicy.callers" . | fromYaml -}}
{{- if ne (include "agenta.isPortNumber" $target.port) "true" -}}
{{- fail (printf "\n\nCONFIGURATION ERROR: networkPolicy.enabled needs a port number from 1 to 65535 for each pod that a policy covers, and %s is empty or not such a number. Correct %s, or remove it to use the default.\n" $target.portValue $target.portValue) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/* ================================================================
   Validate the ServiceAccount per workload.

   Annotations under serviceAccount.workloads would be ignored without a
   ServiceAccount per workload that this chart creates, and the workload
   would silently miss the cloud right they bind. With `create: false`
   the names derive from serviceAccount.name, so it must be set.
   ================================================================ */}}
{{- define "agenta.validateServiceAccount" -}}
{{- $sa := default dict .Values.serviceAccount -}}
{{- $create := eq (include "agenta.serviceAccount.create" .) "true" -}}
{{- $perWorkload := include "agenta.serviceAccount.perWorkload" . -}}
{{- if and $sa.workloads (not (and $create $perWorkload)) -}}
{{- fail "\n\nCONFIGURATION ERROR: serviceAccount.workloads needs serviceAccount.perWorkload: true and a ServiceAccount that this chart creates. Set perWorkload: true. With serviceAccount.create: false, put the annotations on your own ServiceAccounts and remove serviceAccount.workloads.\n" -}}
{{- end -}}
{{- if and $perWorkload (not $create) (not $sa.name) -}}
{{- fail "\n\nCONFIGURATION ERROR: serviceAccount.perWorkload with serviceAccount.create: false needs serviceAccount.name. Each workload then runs as <name>-<component>, for example <name>-api, and you create those ServiceAccounts.\n" -}}
{{- end -}}
{{- end }}
