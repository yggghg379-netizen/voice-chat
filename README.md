# PINKORI Voice Chat

Authenticated WebRTC voice calling backend for the PINKORI web and mobile clients.

## Architecture

- Browser-to-browser audio uses WebRTC.
- This Vercel project handles authenticated call setup and signaling over short HTTP polling requests.
- Redis stores short-lived call locks and signaling events.
- No audio is uploaded to this service.
- Calls are allowed only between users who are accepted PINKORI friends.
- The API validates the existing PINKORI bearer token against the same Redis session records used by PINKORI Friend and Text Chat.

## Environment

Use the same Upstash Redis database as PINKORI Friend and Text Chat:

- `PINKORI_KV_REST_API_URL`
- `PINKORI_KV_REST_API_TOKEN`

Optional exact client origins:

- `PINKORI_WEB_CLIENT_ORIGIN=https://pinkori.vercel.app`
- `PINKORI_MOBILE_CLIENT_ORIGIN=https://pinkori-mobile-client.vercel.app`

## Deploy

Import this repository into Vercel, assign `pinkori-voice-chat.vercel.app`, add the two Redis environment variables, and deploy. Verify `/api/health`.

## Notes

The initial implementation uses public STUN servers configured by the clients. Networks that block direct peer-to-peer connectivity may require a TURN provider and its credentials. Do not put TURN secrets in client-side code.
