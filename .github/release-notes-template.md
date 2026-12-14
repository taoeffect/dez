# Desktop builds

Linux AppImage and Apple Silicon macOS DMG builds are attached to this release.

<!-- scripts/release-notes.js puts "## Changes" here -->

## Running the macOS app

The macOS app is not notarized because we are not supporting Apple's KYC lockdown of their ecosystem and paying their ransom fee to distribute the app. Because of that, macOS blocks the app at first. The DMG window shows the way past this, with no Terminal and no password:

1. Double-click "Allow Dez". macOS shows "File Not Opened".
2. Check: "Don't warn me when opening applications on this disk image"
3. Click Open Anyway
4. Close the note that opens.
5. Drag Dez onto Applications.
6. Open Dez from Applications.

Did you copy Dez to Applications before step 1? Drag it again, and click Replace. `README.txt` in the DMG tells other ways, such as this Terminal command:

```bash
xattr -dr com.apple.quarantine /Applications/Dez.app
```
