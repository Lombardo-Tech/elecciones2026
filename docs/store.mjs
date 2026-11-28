import { demo, election, firebaseConfig } from "./config.mjs";

const sample = {
  "alcaldia-centro_1": { votes: { a: 125, b: 98, c: 41, blank: 7, null: 5 }, revision: 1 },
  "prefectura-norte_1": { votes: { a: 99, b: 85, c: 54, blank: 12, null: 7 }, revision: 1 },
  "junta-centro_1": { votes: { a: 78, b: 62, c: 16, blank: 4, null: 6 }, revision: 1 },
};

export async function openStore() {
  if (demo) {
    const key = `actas:${election.id}`;
    const read = () => JSON.parse(localStorage.getItem(key)) ?? sample;
    let notify;
    return {
      listen(onData) {
        notify = () => onData(read(), false);
        window.addEventListener("storage", (event) => {
          if (event.key === key || event.key === null) notify();
        });
        notify();
      },
      async save(id, votes, revision) {
        const records = read();
        checkRevision(records[id], revision);
        records[id] = { votes, revision: revision + 1, updatedAt: Date.now() };
        localStorage.setItem(key, JSON.stringify(records));
        notify();
      },
    };
  }

  if (!firebaseConfig.projectId || !firebaseConfig.apiKey || !firebaseConfig.appId) {
    throw new Error("Completa la configuración web de Firebase.");
  }
  const [{ initializeApp }, authApi, dbApi] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js"),
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = authApi.getAuth(app);
  const db = dbApi.getFirestore(app);
  const records = dbApi.collection(db, "elections", election.id, "results");
  const settings = dbApi.doc(db, "elections", election.id, "settings", "capture");
  const operatorEmails = dbApi.collection(db, "operatorEmails");
  const pollingPlaces = dbApi.collection(db, "pollingPlaces");
  async function access(user) {
    if (!user) return { allowed: false, manager: false, needsVerification: false };
    const role = await dbApi.getDocFromServer(dbApi.doc(db, "operators", user.uid));
    if (role.exists()) return { allowed: true, manager: role.data().manager === true, needsVerification: false };
    const invitation = user.email && await dbApi.getDocFromServer(dbApi.doc(operatorEmails, user.email));
    const invited = invitation?.data()?.enabled === true;
    return { allowed: invited && user.emailVerified, manager: false, needsVerification: invited && !user.emailVerified };
  }
  return {
    listen(onData, onError) {
      dbApi.onSnapshot(records, { includeMetadataChanges: true }, (snapshot) => {
        const data = Object.fromEntries(snapshot.docs.map((item) => {
          const value = item.data();
          return [item.id, { ...value, updatedAt: value.updatedAt?.toMillis() }];
        }));
        onData(data, snapshot.metadata.fromCache);
      }, onError);
    },
    watchSettings(onData, onError) {
      return dbApi.onSnapshot(settings, (snapshot) => {
        onData(snapshot.data()?.prefectureEnabled !== false);
      }, onError);
    },
    setPrefectureEnabled: (prefectureEnabled) => dbApi.setDoc(settings, { prefectureEnabled }),
    watchUser(callback, onError) {
      authApi.onAuthStateChanged(auth, async (user) => {
        try {
          const permissions = await access(user);
          if (auth.currentUser === user) callback(user, permissions);
        } catch (error) {
          if (auth.currentUser === user) onError(error);
        }
      }, onError);
    },
    login: (email, password) => authApi.signInWithEmailAndPassword(auth, email, password),
    async register(email, password) {
      const { user } = await authApi.createUserWithEmailAndPassword(auth, email, password);
      if ((await access(user)).needsVerification) await authApi.sendEmailVerification(user);
    },
    resendVerification: () => authApi.sendEmailVerification(auth.currentUser),
    async refreshAccess() {
      const user = auth.currentUser;
      await authApi.reload(user);
      await authApi.getIdToken(user, true);
      return access(user);
    },
    async listOperators() {
      const snapshot = await dbApi.getDocsFromServer(operatorEmails);
      return snapshot.docs.map((item) => [item.id, item.data().enabled]);
    },
    setOperator: (email, enabled) => dbApi.setDoc(dbApi.doc(operatorEmails, email), { enabled }),
    watchPollingPlaces(onData, onError) {
      return dbApi.onSnapshot(pollingPlaces, (snapshot) => {
        onData(snapshot.docs.map((item) => ({ alias: item.id, name: item.data().name })));
      }, onError);
    },
    watchStations(alias, onData, onError) {
      const stations = dbApi.collection(pollingPlaces, alias, "stations");
      return dbApi.onSnapshot(stations, (snapshot) => {
        onData(snapshot.docs.filter((item) => item.data().registered !== false).map((item) => item.id));
      }, onError);
    },
    async addStations(alias, codes) {
      const stations = dbApi.collection(pollingPlaces, alias, "stations");
      const batch = dbApi.writeBatch(db);
      for (const code of codes) batch.set(dbApi.doc(stations, code), { registered: true });
      await batch.commit();
    },
    editStation(alias, previous, next) {
      const oldRef = dbApi.doc(pollingPlaces, alias, "stations", previous);
      const newRef = dbApi.doc(pollingPlaces, alias, "stations", next);
      return dbApi.runTransaction(db, async (transaction) => {
        const old = await transaction.get(oldRef);
        if (!old.exists() || old.data().registered === false) throw new Error("La junta ya no está disponible.");
        if (previous === next) return;
        const target = await transaction.get(newRef);
        if (target.exists() && target.data().registered !== false) throw new Error("Esa junta ya está registrada.");
        for (const contest of election.contests) {
          const act = await transaction.get(dbApi.doc(records, `${contest.id}_${alias}-${previous}`));
          if (act.exists()) throw new Error("Esta junta tiene actas registradas y su código está protegido.");
        }
        transaction.set(newRef, { registered: true });
        transaction.update(oldRef, { registered: false });
      });
    },
    renamePollingPlace: (alias, name) => dbApi.updateDoc(dbApi.doc(pollingPlaces, alias), { name }),
    addPollingPlace(alias, name) {
      const ref = dbApi.doc(pollingPlaces, alias);
      return dbApi.runTransaction(db, async (transaction) => {
        if ((await transaction.get(ref)).exists()) {
          const error = new Error("Ya hay un recinto con ese alias.");
          error.name = "DuplicateAlias";
          throw error;
        }
        transaction.set(ref, { name });
      });
    },
    resetPassword: (email) => authApi.sendPasswordResetEmail(auth, email),
    logout: () => authApi.signOut(auth),
    save(id, votes, revision, alias, code) {
      const ref = dbApi.doc(records, id);
      return dbApi.runTransaction(db, async (transaction) => {
        checkRevision((await transaction.get(ref)).data(), revision);
        const station = await transaction.get(dbApi.doc(pollingPlaces, alias, "stations", code));
        if (!station.exists() || station.data().registered === false) throw new Error("La junta cambió. Selecciónala nuevamente.");
        transaction.set(ref, { votes, revision: revision + 1, updatedAt: dbApi.serverTimestamp() });
      });
    },
  };
}

function checkRevision(record, expected) {
  if ((record?.revision ?? 0) !== expected) {
    const error = new Error("El acta cambió. Carga la última versión y revisa los votos antes de publicar.");
    error.name = "RevisionConflict";
    throw error;
  }
}
