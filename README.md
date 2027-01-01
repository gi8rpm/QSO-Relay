# QSO Relay

Made by GI8RPM.

Automatic logger for JTDX and WSJT-X. It corrects the band, frequency and satellite details for a transverter, then uploads each QSO to your online logbooks.

## Build the installer

On Windows, with Node.js 22 or later:

    npm install
    npm test
    npm run dist

The installer is written to `dist`. To run without installing, use `npm start`.

## Where things are

- `src/wsjtx.js` reads the JTDX/WSJT-X UDP messages
- `src/profiles.js` holds the transverter and satellite corrections and the presets
- `src/satellites.js` lists the satellites and how each logbook spells them
- `src/services.js` has one entry per online logbook
- `src/callbook.js` looks up callsigns on QRZ or HamQTH for the pop-out (`ui/lookup.*`)
- `src/qsostate.js` works out the QSO status shown at the top
- `ui/dxcc.js` and `ui/dxcc-data.js` find the DXCC entity for a callsign and add up the totals for `ui/stats.js`
- `ui/filters.js` holds the log filters
- `src/qrzbook.js` downloads the QRZ logbook, then only the changes to it
- `src/psk.js` receives live reports from PSK Reporter over its MQTT feed, and `ui/psk.js` shows them on the PSK Reporter tab and in its pop-out
- `ui/geomap.js` draws the map under both map pages. `ui/land.js` is the built-in outline, made by `scripts/land.js`
- `ui/home.js` is the Home tab
- `src/place.js` remembers where each window was
- `src/listener.js` listens for messages and passes them on to other programs
- `src/engine.js` keeps the log, the settings and the upload queue, and sorts out what the Upload to logbooks button sends
- `ui/` is the window. `ui/merge.js` matches your QSOs with the QRZ download and is also used for log.txt
- `build/installer.nsh` adjusts the installer

Reception reports come from [PSK Reporter](https://pskreporter.info/) by Philip Gladstone, N1DQ, through the [live feed](http://mqtt.pskreporter.info/) by Tom Fanning, M0LTE. The program keeps one connection and asks only for the callsigns being viewed.

Maps are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The program follows the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/): it fetches only what is on screen, keeps it in the cache and says who it is. If you change this program and publish it under another name, change the User-Agent in `mapTiles()` in `src/main.js`. The built-in outline is from Natural Earth.

Your log is in Documents, in the QSO Relay folder. Settings are in `%APPDATA%\QSO Relay`. Uninstalling keeps both.

## Publish an update

Installed copies look at the newest release in this repository and offer to update.

1. Open the Actions tab on GitHub, choose Release, then Run workflow.
2. Type the new version number, such as 1.11.1, and what is new.
3. A few minutes later the installer is on the Releases page. Installed copies notice within six hours, or at once with Check now in Settings.

The version must be higher than the last one, and the repository must be public. To publish by hand instead, change the version in `package.json`, run `npm run dist`, make a release tagged `v` plus the version, and attach both `QSO-Relay-Setup.exe` and `latest.yml` from `dist`.

Anyone who can publish releases here can put software on every installed copy, so protect the GitHub account with two-factor authentication.
