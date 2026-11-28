Install Dez
===========

Apple has not checked Dez (it is not "notarized"), so macOS asks you
before it opens Dez. There are three ways to answer. Use the first.


Way 1: "Allow Dez" (no password, no Terminal)
---------------------------------------------

1. In the Dez window, double-click "Allow Dez".
2. macOS shows "File Not Opened". Tick
   "Don't warn me when opening applications on this disk image",
   then click Open Anyway.
3. Script Editor opens a short note. Close it.
4. Drag Dez onto Applications.
5. Open Dez from your Applications folder.

Step 2 lets the apps of this disk image open. It does not change
other disk images. A new version of Dez comes on a new disk image,
so do these steps again for it.

Did you drag Dez to Applications before step 2? Drag it again, and
click Replace. A copy that you made before step 2 stays blocked.


Way 2: System Settings (needs an administrator password)
--------------------------------------------------------

1. Drag Dez onto Applications, and open Dez from your Applications
   folder. macOS says that it could not verify Dez. Click Done.
2. Open System Settings, then Privacy & Security. Scroll down to
   Security. There is "Dez.app was blocked to protect your Mac".
   Click Open Anyway next to it. (This button goes away about one
   hour after step 1.)
3. macOS asks again. Click Open Anyway, then enter the name and
   password of an administrator.


Way 3: Terminal
---------------

1. Drag Dez onto Applications.
2. Open Terminal (in Applications, then Utilities). Paste this line,
   and press Return:

       xattr -dr com.apple.quarantine /Applications/Dez.app

3. Open Dez from your Applications folder.

This line removes the "downloaded from the Internet" mark from Dez,
and only from Dez.
