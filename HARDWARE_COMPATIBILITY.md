# Hardware compatibility

| Capability | Implemented interface | Verification |
| --- | --- | --- |
| Desktop browser, keyboard and touch UI | Shared web workspace | See browser verification in [TESTING.md](TESTING.md). |
| Browser receipt printing | System print dialog for an accepted sale | Validate the configured printer, page size and driver on site. |
| Barcode scanners with keyboard-wedge mode | SKU and barcode lookup in the catalog or checkout search | Physical scanner verification pending. |
| Android Bluetooth receipt printing | Sale and return receipts can be sent to paired Bluetooth Classic ESC/POS printers with 58 or 80 mm paper. | Check connection, actual output, text rendering and paper width on each supported printer. |
| Physical cash drawers, weighing scales and label printers | Platform adapters planned. | Physical device and driver verification pending. |
| Android camera and secure local storage | Camera activity, Keystore-backed sessions and the native SQLite checkout queue were verified on an emulator. | Verify barcode decoding and offline checkout on target phones and tablets and sign the release. |
| Windows native printing, SQLite and updates | Windows x64 NSIS preview installer built. Electron print dispatch and SQLite reopen verified on macOS. | Run installed Windows smoke, an upgrade between signed versions, and target printer and scanner checks. |
