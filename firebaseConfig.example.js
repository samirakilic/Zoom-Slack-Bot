const admin = require('firebase-admin');

const serviceAccount = require('./your-firebase-adminsdk-file.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: "https://your-project-id.firebaseio.com"
});

const db = admin.firestore();

module.exports = { admin, db };
