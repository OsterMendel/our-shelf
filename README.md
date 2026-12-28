# Our Shelf

A small phone app that shows only the artists and podcasts you approve. No recommendations, no feed, no charts.
The music plays inside this app, through Spotify's official web player. The phone does not need the Spotify app.

- `app/` is the whole app. These are the files that go online.
- `dev/mock-server.js` is a pretend Spotify for testing: `node dev/mock-server.js 5340`, then open http://127.0.0.1:5340

## Setup (once)

1. **Put `app/` online** at an `https://` address, for example with GitHub Pages.
2. **Create the Spotify connection.** Sign in at https://developer.spotify.com/dashboard with a Premium account, and create an app. The app's name must not begin with "Spot".
   - Redirect URI: the exact address from step 1, including the final `/`.
   - If the phone uses a different Spotify account from the one that created the app, add that account's email under *User Management*.
3. **Copy the Client ID** into `app/config.js`, or paste it on the app's first screen. Never use the *Client secret*.
4. **Open the address on the phone** and add it to the Home Screen (iPhone: Safari > Share > Add to Home Screen. Android: Chrome menu > Add to Home screen). Then open it from the new icon and sign in.

## Good to know

- If nothing plays, open *Change what's here > Check the player*. It says what is wrong and can be copied and sent.
- Closing the app stops the sound. Opening it again and tapping play carries on from the same place.
- When an album ends, Spotify may try to continue with its own choices. The app pauses it.
- On a locked phone, a playing song or episode should continue, but moving on to the next song may wait until the app is opened. This depends on the phone.
- For every update, raise the version number everywhere: `VERSION` in `app.js`, `CACHE` and the `?v=` in `sw.js`, and the `?v=` in `index.html`. Phones then switch by themselves when the app is opened.
- Spotify's script makes only one player ready per page, and says nothing when its server turns the player away. So the app reconnects the same player, and loads the script again for a fresh start. Never create a second `Spotify.Player`.
- Spotify's web player asks for permission to see the account's email and subscription. The app never reads them.
- The approved list is stored only on that phone. *Change what's here > Copy the whole list* makes a backup. Copy it on another phone and tap *Paste our list* on the empty shelf, or paste it into the search box.
- If two people share one Spotify account, only one can listen at a time.
- Signing in lasts up to 180 days on each phone. On iPhone, sign in from the Home Screen icon: Safari and the icon keep separate sign-ins and lists.
- Personal Spotify apps allow the owner plus five other people.
- Music and podcasts both come from Spotify because its rules forbid mixing its content with other services.
