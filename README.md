# Onshape Bambu Preview

Open one Onshape part as a new Bambu Studio 3MF project containing one build plate. Each request saves a separately named file and launches a separate Bambu Studio window. The project is ready for inspection in Prepare. Bambu Studio handles slicing when you choose Slice plate.

## Install on this Mac

The helper uses Node.js, Bambu Studio in Applications, and the Codex Onshape MCP Keychain entry already set up for cad.onshape.com. Run `./install.sh` from the extracted folder to install the helper and start the user LaunchAgent. It listens at `http://localhost:43761`.

The installer writes the private **Onshape menu URLs.txt** file inside `~/Library/Application Support/Onshape Bambu Preview`. It contains the two Action URLs and a local capability token. Copy the URLs only into your Onshape app configuration.

## Register the Onshape menu action

1. Open Onshape **My account → Developer → OAuth applications** in the account that can export your part. Create or select your Onshape OAuth application.
2. Select **Extensions → Add extension**. Name it **Check printability in Bambu Studio**. Set **Location** to **Tree context menu**, **Context** to **Part**, and **Action type** to **Open in new window**. Paste the Part Studio URL from **Onshape menu URLs.txt** as the **Action URL**.
3. Make the Onshape application available to your account. Onshape's documentation describes subscribing to an app store entry for individual accounts and assigning the app to permitted users for company accounts.
4. Right-click a solid in the Part Studio's Parts list and select **Check printability in Bambu Studio**. The browser shows progress. Bambu Studio then opens the generated file.

For an assembly, add a second extension with **Context** set to **Instance** and paste the Assembly instance URL. This route needs the tab ID, complete occurrence path, and active assembly configuration to resolve the exact source part. The helper uses the selected occurrence's stored source microversion and part configuration. If required selection parameters are unavailable, it displays an error before creating a file.

Use the localhost hostname in the generated Action URL. Onshape’s Developer settings reject explicit IPv4 addresses. If your account requires a hosted HTTPS Action URL, the installed helper still works locally and the native menu needs a permitted handoff URL. See [Onshape's extension documentation](https://onshape-public.github.io/docs/app-dev/extensions/#tree-context-menu).

## Files and presets

Projects go to `~/Documents/Onshape Print Previews`. The bridge exports binary STL in millimeters, then uses Bambu Studio's CLI with the saved stock machine, process, and first filament preset. It checks that the project contains one plate and one model instance before saving and opening it.

Automatic opening needs Bambu Studio’s single-instance setting to be off. If automatic opening cannot be confirmed, the status page still shows the generated file path.

The default Bambu application path is `/Applications/BambuStudio.app`. A foreground run can override `BAMBU_STUDIO_APP`, `ONSHAPE_BAMBU_OUTPUT`, `BAMBU_MACHINE_PRESET`, `BAMBU_PROCESS_PRESET`, and `BAMBU_FILAMENT_PRESET`. For custom printer or process presets, supply the absolute paths to full exported settings with `BAMBU_MACHINE_SETTINGS`, `BAMBU_PROCESS_SETTINGS`, and optionally `BAMBU_FILAMENT_SETTINGS`. The importer needs a solid selected in Onshape and export access to the document.

To inspect the local install status, run `launchctl print "gui/$(id -u)/com.local.onshape-bambu-preview"`. The local service log is `~/Library/Application Support/Onshape Bambu Preview/helper.log`.
