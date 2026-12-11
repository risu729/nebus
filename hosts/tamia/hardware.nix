# From `nixos-generate-config` on tamia (GMKtec NucBox G3 Plus, Intel N150), without
# `dm-snapshot`, which only the previous Ubuntu's LVM needed.
{ config, modulesPath, ... }:
{
  imports = [ (modulesPath + "/installer/scan/not-detected.nix") ];

  nixpkgs.hostPlatform = "x86_64-linux";

  boot.initrd.availableKernelModules = [
    "xhci_pci"
    "ahci"
    "nvme"
    "sdhci_pci"
  ];
  boot.kernelModules = [ "kvm-intel" ];

  hardware.cpu.intel.updateMicrocode = config.hardware.enableRedistributableFirmware;
}
