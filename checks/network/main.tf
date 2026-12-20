# A data-only root with the provider and lock of oci/, without its state backend.
data "oci_core_vcns" "cluster" {
  compartment_id = var.compartment_ocid
  display_name   = "nebus"
  state          = "AVAILABLE"
}

locals {
  vcn = one(data.oci_core_vcns.cluster.virtual_networks)
}

data "oci_core_security_lists" "cluster" {
  compartment_id = var.compartment_ocid
  vcn_id         = local.vcn.id
}

data "oci_core_subnets" "nodes" {
  compartment_id = var.compartment_ocid
  vcn_id         = local.vcn.id
  display_name   = "nodes"
  state          = "AVAILABLE"
}

data "oci_core_network_security_groups" "nodes" {
  compartment_id = var.compartment_ocid
  vcn_id         = local.vcn.id
  display_name   = "nodes"
  state          = "AVAILABLE"
}

data "oci_core_network_security_group_security_rules" "ingress" {
  network_security_group_id = local.nsg.id
  direction                 = "INGRESS"
}

data "oci_core_vnic_attachments" "cluster" {
  compartment_id = var.compartment_ocid
}

data "oci_core_vnic" "nodes" {
  for_each = toset([for a in local.attached : a.vnic_id])
  vnic_id  = each.key
}

locals {
  default_list = one([for s in data.oci_core_security_lists.cluster.security_lists : s if s.id == local.vcn.default_security_list_id])
  subnet       = one(data.oci_core_subnets.nodes.subnets)
  nsg          = one(data.oci_core_network_security_groups.nodes.network_security_groups)
  ingress      = data.oci_core_network_security_group_security_rules.ingress.security_rules
  attached     = [for a in data.oci_core_vnic_attachments.cluster.vnic_attachments : a if a.state == "ATTACHED"]
}

output "default_list_empty" {
  value = length(local.default_list.ingress_security_rules) == 0 && length(local.default_list.egress_security_rules) == 0
}

# Verify all attachments in the dedicated compartment. Fail closed if another
# subnet, security list, instance or network security group is attached.
output "node_attachments_match" {
  value = (
    toset(local.subnet.security_list_ids) == toset([local.default_list.id]) &&
    length(local.attached) == 3 && length(distinct(local.attached[*].instance_id)) == 3 &&
    length(data.oci_core_vnic.nodes) == 3 && alltrue([
      for nic in data.oci_core_vnic.nodes :
      nic.is_primary && nic.subnet_id == local.subnet.id && toset(nic.nsg_ids) == toset([local.nsg.id])
    ])
  )
}

output "ingress_matches" {
  value = (
    length(local.ingress) == 3 && alltrue([
      for rule in local.ingress :
      rule.direction == "INGRESS" && rule.source_type == "CIDR_BLOCK" && !rule.stateless
    ]) &&
    toset([for rule in local.ingress : rule.source if rule.protocol == "all"]) == toset(["10.0.0.0/16", one(local.vcn.ipv6cidr_blocks)]) &&
    anytrue([for rule in local.ingress :
      rule.protocol == "58" && rule.source == "::/0" &&
      anytrue([for icmp in rule.icmp_options : icmp.type == 2 && icmp.code == 0])
    ])
  )
}
