# One VCN with one regional public subnet. Nothing listens on the internet: each
# node's ephemeral public IPv4 address carries only its outbound traffic (SideroLink
# to Omni, cloudflared to Cloudflare). See docs/infrastructure.md.
resource "oci_core_vcn" "nebus" {
  compartment_id = var.compartment_ocid
  cidr_blocks    = ["10.0.0.0/16"]
  display_name   = "nebus"

  # An Oracle-allocated /56 of global unicast addresses (owner, 2026-12-12 02:17 UTC
  # (11:17 JST): IPv6 for the cluster, independent of the exit). Added to the running
  # VCN in place (AddIpv6VcnCidr); OCI cannot remove IPv6 from a VCN again. The plan
  # of that update could not know the prefix, so the subnet, routes, rules and node
  # addresses that use it came in a second change (docs/infrastructure.md).
  #
  # is_oracle_gua_allocation_enabled is left unset: the provider allocates an Oracle
  # GUA prefix when it is unset, and it never reads the attribute back from OCI, so a
  # value in the configuration that the state lacks makes every apply call
  # AddIpv6VcnCidr again, which OCI rejects once the prefix exists (oracle/oci v9.16.0,
  # core_vcn_resource.go).
  is_ipv6enabled = true
}

locals {
  vcn_ipv6_prefix = oci_core_vcn.nebus.ipv6cidr_blocks[0]
}

resource "oci_core_internet_gateway" "nebus" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.nebus.id
  display_name   = "nebus"
}

# The subnet uses the VCN's default route table and default security list.
resource "oci_core_default_route_table" "nebus" {
  manage_default_resource_id = oci_core_vcn.nebus.default_route_table_id

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.nebus.id
  }

  route_rules {
    destination       = "::/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.nebus.id
  }
}

# No rules: the default security list would otherwise allow SSH from anywhere.
# The NSG below holds every rule.
resource "oci_core_default_security_list" "nebus" {
  manage_default_resource_id = oci_core_vcn.nebus.default_security_list_id
}

resource "oci_core_subnet" "nodes" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.nebus.id
  cidr_block     = "10.0.0.0/24"
  display_name   = "nodes"

  # The first /64 of the VCN's /56; OCI's IPv6 subnets are all /64.
  ipv6cidr_blocks = [cidrsubnet(local.vcn_ipv6_prefix, 8, 0)]
}

resource "oci_core_network_security_group" "nodes" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.nebus.id
  display_name   = "nodes"
}

# Rules are stateful (the default), so replies to outbound traffic come back in.
resource "oci_core_network_security_group_security_rule" "nodes_ingress_vcn" {
  network_security_group_id = oci_core_network_security_group.nodes.id
  description               = "All traffic from inside the VCN"
  direction                 = "INGRESS"
  protocol                  = "all"
  source                    = "10.0.0.0/16"
  source_type               = "CIDR_BLOCK"
}

resource "oci_core_network_security_group_security_rule" "nodes_ingress_vcn_ipv6" {
  network_security_group_id = oci_core_network_security_group.nodes.id
  description               = "All traffic from inside the VCN over IPv6"
  direction                 = "INGRESS"
  protocol                  = "all"
  source                    = local.vcn_ipv6_prefix
  source_type               = "CIDR_BLOCK"
}

# ICMPv6 Packet Too Big from anywhere, for path MTU discovery over IPv6: routers on
# the path send it, so it is not a reply the stateful rules let in. OCI's default
# security list has the same rule for IPv6 VCNs; the emptied one here does not.
resource "oci_core_network_security_group_security_rule" "nodes_ingress_icmpv6_too_big" {
  network_security_group_id = oci_core_network_security_group.nodes.id
  description               = "ICMPv6 Packet Too Big, for path MTU discovery"
  direction                 = "INGRESS"
  protocol                  = "58"
  source                    = "::/0"
  source_type               = "CIDR_BLOCK"

  icmp_options {
    type = 2
    code = 0
  }
}

resource "oci_core_network_security_group_security_rule" "nodes_egress_all" {
  network_security_group_id = oci_core_network_security_group.nodes.id
  description               = "All outbound traffic"
  direction                 = "EGRESS"
  protocol                  = "all"
  destination               = "0.0.0.0/0"
  destination_type          = "CIDR_BLOCK"
}

resource "oci_core_network_security_group_security_rule" "nodes_egress_all_ipv6" {
  network_security_group_id = oci_core_network_security_group.nodes.id
  description               = "All outbound IPv6 traffic"
  direction                 = "EGRESS"
  protocol                  = "all"
  destination               = "::/0"
  destination_type          = "CIDR_BLOCK"
}
