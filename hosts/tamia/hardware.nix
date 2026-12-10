# Written from the installed Ubuntu's lspci before the first install (GMKtec NucBox G3 Plus,
# Intel N150). Replace it with the output of `nixos-anywhere --generate-hardware-config`.
{ config, modulesPath, ... }:
{
  imports = [ (modulesPath + "/installer/scan/not-detected.nix") ];

  nixpkgs.hostPlatform = "x86_64-linux";

  boot.initrd.availableKernelModules = [
    "xhci_pci"
    "ahci"
    "nvme"
    "usb_storage"
    "sd_mod"
    "sdhci_pci"
  ];
  boot.kernelModules = [ "kvm-intel" ];

  hardware.cpu.intel.updateMicrocode = config.hardware.enableRedistributableFirmware;
}
