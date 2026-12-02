// Google sign-in and online storage (Firebase). Loaded only when saving online is used.
// Data lives at users/{your id}/data/{repertoire|practice}; the database rules let each
// signed-in person read and write only their own documents.
const BASE = 'https://www.gstatic.com/firebasejs/13.4.0/';
let auth, db, A, F;

export async function init(config) {
  if (auth) return;
  const [app, a, f] = await Promise.all([
    import(BASE + 'firebase-app.js'),
    import(BASE + 'firebase-auth.js'),
    import(BASE + 'firebase-firestore-lite.js'),
  ]);
  const fbApp = app.initializeApp(config);
  A = a;
  F = f;
  auth = a.getAuth(fbApp); // stays signed in in this browser
  db = f.getFirestore(fbApp);
}

export const watchUser = (cb) => A.onAuthStateChanged(auth, cb);
export const signIn = () => A.signInWithPopup(auth, new A.GoogleAuthProvider());
export const signOut = () => A.signOut(auth);

const ref = (uid, name) => F.doc(db, 'users', uid, 'data', name);
export async function readDoc(uid, name) {
  const snap = await F.getDoc(ref(uid, name));
  return snap.exists() ? snap.data() : null;
}
export const writeDoc = (uid, name, data) => F.setDoc(ref(uid, name), data);
