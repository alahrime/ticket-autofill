// The desk's (web/admin.html's) passkey confirmation, built to /app/assets/passkey.js: the page imports it when a
// sensitive action is answered 401 `confirm`, shows its own dialog, and calls this. Our own code and
// @simplewebauthn/browser, bundled; no other script.
export { confirmWithPasskey, DIDNT_WORK } from './passkey';
