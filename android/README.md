# SDU Monthly Communique: Android app

A small Android app that opens the reader site (https://flipcraft.onrender.com) full screen.
Links to the site stay in the app; all other links, downloads, mail and phone links open
outside it. Readers can open Communique email links straight in the app.

- Package: `works.sdu.communique`, min Android 6.0 (API 23), target API 34
- Name and icon: "SDU Monthly Communique", navy (#204262) with white "SDU"
- Code: `src/works/sdu/communique/MainActivity.java` (one plain WebView activity, no libraries)

## Build

Built with Ubuntu's packaged Android tools (no Android Studio needed):

```
sudo apt-get install aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 openjdk-17-jdk
KEYSTORE=/path/to/sdu-communique.jks KS_PASS='...' ./build.sh
```

The signed APK is written to `build/SDU-Monthly-Communique.apk`.

## Signing key

The keystore is NOT in this repository and must never be committed (`*.jks` is ignored).
It is kept privately by Ali, with its password. Every update, and any Play Store upload,
must be signed with that same key, otherwise installed copies cannot update.

## Releasing an update

1. Raise `android:versionCode` (by 1) and `android:versionName` in `AndroidManifest.xml`.
2. Build with the same keystore.
3. Share the new APK; installing it over the old one keeps readers' saved settings.

For the Play Store, the same app can be uploaded later (Google will ask for an AAB or
APK signed with this key, plus store listing and privacy policy).
