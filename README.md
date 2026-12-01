# JARVIS Android Starter (PWA)

This is a phone-friendly starter project for a Telugu/English AI assistant.

## Important
- The app is a Progressive Web App (PWA), not a native APK.
- AI replies require a server-side `OPENAI_API_KEY`.
- Never put an API key in `public/app.js`, HTML, or any browser code.
- API calls may incur charges. Ask a parent/guardian to help review account setup, billing, and usage limits before enabling paid API access.
- Microphone support requires HTTPS and browser permission. Voice recognition availability and Telugu quality depend on the browser/device speech service.
- Speech output uses voices installed on the phone; a Telugu voice may not be installed.

## Deploy using Replit from Android
1. Open Replit in the browser or its Android app and sign in according to its age and account rules.
2. Create a new Node.js app.
3. Upload these project files, keeping `server.js`, `package.json`, and the `public` folder in the project root.
4. In the project tools, open Secrets and add `OPENAI_API_KEY` with the key supplied through an approved account setup. Do not paste it into chat or source files.
5. Run the app. Replit installs dependencies from `package.json` and starts `node server.js`.
6. Open the published HTTPS URL on your Android phone.
7. In Chrome, use the three-dot menu and choose **Install app** or **Add to Home screen**.

## Local run (for a later computer setup)
1. Install Node.js.
2. Run `npm install`.
3. Set `OPENAI_API_KEY` as an environment variable.
4. Run `npm start`.

## First test
- Type: `Hello JARVIS, introduce yourself in Telugu and English.`
- Choose English or Telugu in the voice language menu.
- Tap the microphone and allow access when asked.
- If Telugu voice recognition or speech output is missing, install/enable a Telugu language voice service in Android settings, or use typing.

## Current limitations
This starter answers questions and speaks replies. It does not yet control other apps, read notifications, access contacts, or run continuously in the background. Those features need separate Android integrations, explicit permissions, and safety checks.
