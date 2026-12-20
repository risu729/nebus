# Private Gateway rehearsal

This is an offline proposal for the
[Gateway test](https://github.com/risu729/nebus/issues/197). Neither base is
in a Flux root. The caller is the future
[inbound HTTP connector](https://github.com/risu729/nebus/issues/196).
The [network exit](https://github.com/risu729/nebus/issues/158) needs none
of this. No application, public hostname, DNS record or tunnel is configured
here.

## What to review

- Keep [Cilium under Omni](../../docs/cluster.md#cilium). Cilium 1.20.6
  [targets Gateway API 1.6.3](https://github.com/cilium/cilium/blob/v1.20.6/Documentation/conf.py#L95).
  Its
  [required v1 kinds](https://github.com/cilium/cilium/blob/v1.20.6/operator/pkg/gateway-api/helpers/schemes.go#L22)
  are GatewayClass, Gateway, HTTPRoute, GRPCRoute, TLSRoute, ReferenceGrant and
  BackendTLSPolicy. Use the
  [standard CRDs](https://github.com/kubernetes-sigs/gateway-api/releases/tag/v1.6.3).
  No experimental routes or TLS secret copying are needed for this HTTP test.
- The
  [class config](https://github.com/cilium/cilium/blob/v1.20.6/pkg/k8s/apis/cilium.io/v2alpha1/gatewayclassconfig_types.go#L88)
  supports LoadBalancer and NodePort. The proposed LoadBalancer has no
  NodePorts.
  [LB IPAM](https://github.com/cilium/cilium/blob/v1.20.6/Documentation/network/lb-ipam.rst)
  can assign two private addresses for status to just the generated Service. The
  [Gateway annotations](https://github.com/cilium/cilium/blob/v1.20.6/operator/pkg/model/ingestion/gateway.go#L153)
  reach the
  [generated Service](https://github.com/cilium/cilium/blob/v1.20.6/operator/pkg/model/translation/gateway-api/translator.go#L128).
  Cilium's
  [frontend filter](https://github.com/cilium/cilium/blob/v1.20.6/pkg/loadbalancer/reflectors/conversions.go#L554)
  should then install only its ClusterIPs. This does **not** prevent a separate
  cloud controller from provisioning a load balancer.
- Only the connector namespace and service account may reach the
  [ingress identity](https://github.com/cilium/cilium/blob/v1.20.6/Documentation/network/servicemesh/ingress-reference.rst#L40)
  on TCP 8080. Only that identity may reach the disposable backend.
  The first policy affects **every** Cilium Gateway and Ingress. This
  assumes exclusive use, no overlapping allows and administrator-only
  writes to connector pods, policies and both namespaces. The
  [listener default](https://github.com/kubernetes-sigs/gateway-api/blob/v1.6.3/config/crd/standard/gateway.networking.k8s.io_gateways.yaml#L583)
  permits routes only in its namespace. Anyone able to add another listener
  could share the ingress identity. Host processes remain trusted.
  Never treat a client-supplied IP header as authentication.

## Offline checks

From the repository root, with the [toolchain](../../docs/development.md)
installed, run the following.

```sh
mise run omni:check
mise exec -- helm template cilium omni/cilium --namespace kube-system \
  -f kubernetes/gateway/cilium-values.yaml
mise exec -- bun .github/scripts/check-gateway.js
```

The hk step rejects this rehearsal in the rendered cluster root, its
local Flux sync targets and Omni manifests, including inline YAML. It
checks both the Cilium values and the rendered ConfigMap for Gateway API
activation. Review the guard in the activation change.

On 2026-12-20 20:36 UTC (2026-12-21 05:36 JST), Helm 4.3.3 rendered the overlay
with Gateway API enabled, secret sync and host networking disabled. The hk check
rendered both bases with kubectl 1.37.4 and checked the listener, Service, route
and policies. A separate local schema pass against the
[Kubernetes 1.37 schemas](https://github.com/yannh/kubernetes-json-schema/tree/master/v1.37.0-standalone-strict)
and the versioned Gateway API and Cilium CRDs accepted all 12 objects. These
checks cannot establish admission, controller behavior or connectivity. Cilium
1.20 tests up to Kubernetes 1.36.

## Future rollout and rollback

1. Obtain approval for live changes. Verify a private path to the
   connector, no existing ingress consumers or competing policies, no
   cloud load balancer controller, L2 or BGP announcements, and no
   overlaps with either proposed address including VPNs. Confirm Talos
   supports TPROXY, kube-proxy replacement and Envoy. Install the reviewed
   CRDs first. Wait for Established. Review the overlay as a change to
   Omni's values and rendered file. Verify Cilium and DNS health after
   rollout. Never install a second chart.

2. Reconcile [guard](guard/) first. Check policy status and endpoint
   enforcement before adding [probe](probe/). Require Accepted on the
   class, Accepted and Programmed on the Gateway, exactly one attached
   route, Accepted and ResolvedRefs on its parent, and current observed
   generations. Check both ClusterIPs, no NodePort, and **only** ClusterIP
   frontends on each agent. Stop if any node or load balancer address
   serves the listener.

   ```sh
   kubectl get gatewayclass gateway-probe -o yaml
   kubectl -n gateway-probe get gateway,httproute,svc -o yaml
   kubectl -n gateway-probe get ciliumnetworkpolicy
   kubectl get ciliumclusterwidenetworkpolicy gateway-probe-connector
   ```

3. From an authorized disposable client with the exact connector identity
   and egress rules, expect `nebus-probe` over IPv4 and IPv6. Test the
   real connector before opening any application. Set the tunnel origin's
   HTTP Host header to `probe.invalid` for this synthetic route.

   ```sh
   origin=http://cilium-gateway-probe.gateway-probe.svc.cluster.local:8080
   curl -4fsS --max-time 5 -H 'Host: probe.invalid' "$origin/ready"
   curl -6fsS --max-time 5 -H 'Host: probe.invalid' "$origin/ready"
   ```

4. Require rejection for a different Host, a different path and a route
   from another namespace. Repeat the requests with another service
   account in the connector namespace and a pod in another namespace,
   adding `CF-Connecting-IP: 192.0.2.1`. Neither may reach the listener.
   Even the connector must fail directly against the backend Service
   and pod addresses. Verify both hops in Hubble. This static backend
   cannot prove header rewriting. Test that separately at the real
   connector with synthetic input before trusting the header.

5. After an approved operator restart, change the test path, verify that only
   the new path works, then revert. A stale Envoy configuration can hide
   [reconciliation failures](https://github.com/cilium/cilium/issues/48083). For
   a separately approved temporary hostname, check DNS, HTTPS, connector JWT
   validation, missing and wrong-audience session denial and
   [native client requirements](../../docs/platform.md#where-to-authenticate).
   Keep unused admin paths closed.

6. On any failure or at the end of the test, withdraw the public route
   and DNS, remove the test client and probe resources, and confirm the
   generated Service, frontends and listener are gone **before** removing
   guards. Revert the Omni change if abandoning the pilot. Preserve shared
   CRDs and verify Cilium and CoreDNS again. Record the observations
   in the [Gateway issue](https://github.com/risu729/nebus/issues/197).
