# The dmgbuild settings of Dez's DMG. scripts/build-macos-dmg.js runs dmgbuild
# with this file and gives the paths with -D. The icon places must match the
# art of background.svg (1 unit there is 1 point here).
#
# The art is taller than the place for it: Finder shows its path bar and status
# bar in this window when the user turned them on for all windows (this file
# cannot turn them off), and the two bars hide the bottom 56 points. So no
# icon or label is in that band. Finder shows scroll bars when an icon label
# comes near the right edge, so README.txt is not at the far right.
#
# https://dmgbuild.readthedocs.io/en/latest/settings.html
import os.path

app = defines["app"]
stage = defines["stage"]

format = "UDZO"
filesystem = "HFS+"
files = [
    app,
    os.path.join(stage, "Allow Dez.scpt"),
    os.path.join(stage, "README.txt"),
]
symlinks = {"Applications": "/Applications"}
# Not Dez.app: the flag is an xattr (com.apple.FinderInfo) on the bundle, and
# `codesign --verify --strict` refuses an app with it. Finder hides ".app"
# by default.
hide_extensions = ["Allow Dez.scpt", "README.txt"]
icon = defines["volume_icon"]
# dmgbuild joins background@2x.png, next to background.png, into one HiDPI TIFF.
background = os.path.join(stage, "background.png")

# Finder places a window from the bottom-left corner of the screen. The size
# is the art plus the 32-point title bar.
window_rect = ((200, 200), (720, 608))
default_view = "icon-view"
icon_size = 72
text_size = 13
icon_locations = {
    "Allow Dez.scpt": (112, 124),
    "Dez.app": (160, 334),
    "Applications": (520, 334),
    "README.txt": (612, 420),
}
