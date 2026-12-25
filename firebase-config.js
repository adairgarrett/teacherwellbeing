// FacultyWell Firebase Configuration
// Paste your Firebase Web App config here once your Firebase project is created.
// While apiKey is empty, FacultyWell runs cleanly in Local Preview Mode (with
// cross-tab BroadcastChannel sync and zero sample data). As soon as these values
// are filled in, the app automatically connects to live Firebase Auth, Firestore
// real-time multi-school sync, and FCM Web Push notifications.

window.FACULTYWELL_FIREBASE_CONFIG = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
  // Optional: Web Push VAPID public key from Firebase Console -> Project Settings -> Cloud Messaging
  vapidKey: ""
};

window.FACULTYWELL_IS_FIREBASE_CONFIGURED = function () {
  const cfg = window.FACULTYWELL_FIREBASE_CONFIG;
  return Boolean(cfg && cfg.apiKey && cfg.projectId && cfg.appId);
};
