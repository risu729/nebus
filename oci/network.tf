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
  # cannot know the prefix before this applies, so the subnet, routes, rules and node
  # addresses that use it follow in a second change (docs/infrastructure.md).
  is_ipv6enabled                   = true
  is_oracle_gua_allocation_enabled = true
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

resource "oci_core_network_security_group_security_rule" "nodes_egress_all" {
  network_security_group_id = oci_core_network_security_group.nodes.id
  description               = "All outbound traffic"
  direction                 = "EGRESS"
  protocol                  = "all"
  destination               = "0.0.0.0/0"
  destination_type          = "CIDR_BLOCK"
}
