# Our Shelf

A small phone app that shows only the artists and podcasts you approve. No recommendations, no feed, no charts.
Spotify's own app on the phone makes the sound; this app is the only thing you need to look at.

- `app/` is the whole app. These are the files that go online.
- `dev/mock-server.js` is a pretend Spotify for testing: `node dev/mock-server.js 5340`, then open http://127.0.0.1:5340

## Setup (once)

1. **Put `app/` online** at an `https://` address, for example with GitHub Pages.
2. **Create the Spotify connection.** Sign in at https://developer.spotify.com/dashboard with a Premium account, create an app and choose *Web API*. The app's name must not begin with "Spot".
   - Redirect URI: the exact address from step 1, including the final `/`.
   - If the phone uses a different Spotify account from the one that created the app, add that account's email under *User Management*.
3. **Copy the Client ID** into `app/config.js`, or paste it on the app's first screen. Never use the *Client secret*.
4. **On the phone**, install Spotify and sign in. In its playback settings, turn **Autoplay** off. Otherwise Spotify adds its own choices when an album ends.
5. **Open the address on the phone** and add it to the Home Screen (iPhone: Safari > Share > Add to Home Screen. Android: Chrome menu > Add to Home screen). Then open it from the new icon and sign in.

## Good to know

- If Spotify has been closed for a while, the app asks to wake it: tap *Open Spotify*, come back, and the choice starts.
- The approved list is stored only on that phone. *Change what's here > Copy the whole list* makes a backup; paste it into the search box to restore it or to fill a second phone.
- If two people share one Spotify account, only one can listen at a time.
- Personal Spotify apps allow the owner plus five other people.
- Music and podcasts both come from Spotify because its rules forbid mixing its content with other services.
