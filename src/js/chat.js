import { db } from "./firebase-config.js";
import { 
    ref, set, get, push, off, onValue, update, query, orderByKey, limitToLast 
} from "https://www.gstatic.com/firebasejs/12.13.0/firebase-database.js";

let activeChatRef = null;
let friendPreviewRefs = [];
let friendRequestRef = null;

export function stopChatListener() {
    if (activeChatRef) {
        console.log("Menghentikan listener chat...");
        off(activeChatRef);
        activeChatRef = null;
    }
}

export function stopFriendPreviews() {
    friendPreviewRefs.forEach(p => p.off());
    friendPreviewRefs = [];
}

export function stopFriendRequestListener() {
    if (friendRequestRef) {
        off(friendRequestRef);
        friendRequestRef = null;
    }
}

// Mendengarkan inbox permintaan pertemanan milik user yang sedang login.
// Firebase rules membatasi pembacaan node ini hanya untuk pemiliknya.
export function listenFriendRequests(state, uiCallbacks) {
    stopFriendRequestListener();
    friendRequestRef = ref(db, `permintaan_pertemanan/${state.myUid}`);
    onValue(friendRequestRef, async (snap) => {
        const uids = snap.exists() ? Object.keys(snap.val()) : [];
        const requests = [];
        for (const uid of uids) {
            const profileSnap = await get(ref(db, 'users/' + uid));
            const profile = profileSnap.exists() ? profileSnap.val() : null;
            requests.push({
                uid,
                nama_lengkap: (profile && profile.nama_lengkap) || 'Pengguna tidak dikenal',
                username: (profile && profile.username) || ''
            });
        }
        state.friendRequests = requests;
        uiCallbacks.renderFriendRequests();
    }, (error) => {
        // Terjadi bila aturan database di server belum memuat node ini.
        console.error(
            'Permintaan pertemanan tidak dapat dimuat (' + error.code + '). '
            + 'Jalankan "firebase deploy --only database" agar inbox permintaan bisa dibaca.'
        );
        state.friendRequests = [];
        uiCallbacks.renderFriendRequests();
    });
}

// Menjaga preview pesan terakhir setiap teman tetap hidup di daftar teman
// (mirip WhatsApp) dengan membaca hanya 1 pesan terakhir per room.
function startFriendPreviews(state, uiCallbacks) {
    stopFriendPreviews(); // Hindari listener ganda saat daftar dimuat ulang
    state.friends.forEach(friend => {
        const roomId = getRoomId(state.myUid, friend.uid);
        const q = query(ref(db, `pesan_pribadi/${roomId}`), orderByKey(), limitToLast(1));
        const listener = onValue(q, (snap) => {
            let lastMsg = null;
            snap.forEach(child => {
                lastMsg = { ...child.val(), id: child.key };
            });
            friend.lastMsg = lastMsg;
            uiCallbacks.updateFriendPreview(friend.uid, lastMsg);
        }, (error) => {
            // Preview hanyalah pelengkap: jangan sampai error permission
            // menggagalkan seluruh daftar teman.
            console.warn(`Preview ${roomId} tidak dapat dimuat:`, error.code);
            uiCallbacks.updateFriendPreview(friend.uid, null);
        });
        friendPreviewRefs.push({ off: () => off(q) });

        // Pantau apakah lawan sudah menambahkan kita balik. Selama belum,
        // chat tetap terkunci dan pesan tidak boleh dikirim.
        const mutualRef = ref(db, `users/${friend.uid}/daftar_teman/${state.myUid}`);
        onValue(mutualRef, async (snap) => {
            const mutual = snap.exists();
            if (friend.mutual === mutual) return;
            friend.mutual = mutual;
            // Daftar dimuat ulang supaya listener preview pesan ikut hidup
            // (sebelumnya bisa gagal karena belum punya akses ke room).
            await loadFriendList(state, uiCallbacks);
        });
        friendPreviewRefs.push({ off: () => off(mutualRef) });
    });
}

async function isMutualFriend(myUid, otherUid) {
    const [mine, theirs] = await Promise.all([
        get(ref(db, `users/${myUid}/daftar_teman/${otherUid}`)),
        get(ref(db, `users/${otherUid}/daftar_teman/${myUid}`))
    ]);
    return mine.exists() && theirs.exists();
}


function getRoomId(uidA, uidB) {
    return uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
}

// Penolakan permission biasanya bukan bug aplikasi, melainkan aturan database
// di server yang masih versi lama. Terjemahkan agar bisa langsung ditindak.
function errorMessage(error, aksi) {
    if (error && error.code === 'PERMISSION_DENIED') {
        return `${aksi} ditolak server (permission denied). Aturan database Firebase `
            + `kemungkinan belum diperbarui: jalankan "firebase deploy --only database" `
            + `lalu coba lagi.`;
    }
    return `${aksi} gagal: ${error && error.message ? error.message : 'kesalahan tidak diketahui'}`;
}

export async function loadFriendList(state, uiCallbacks) {
    state.loadingFriends = true;
    uiCallbacks.updateFriendsLoading(true);
    try {
        const snapshot = await get(ref(db, `users/${state.myUid}/daftar_teman`));
        if (!snapshot.exists()) {
            state.friends = [];
            uiCallbacks.renderFriendList();
            startFriendPreviews(state, uiCallbacks);
            return;
        }
        const friendsUids = Object.keys(snapshot.val());
        const tempFriends = [];
        for (let fUid of friendsUids) {
            const [userSnapshot, mutualSnapshot] = await Promise.all([
                get(ref(db, 'users/' + fUid)),
                get(ref(db, `users/${fUid}/daftar_teman/${state.myUid}`))
            ]);
            // Profil yang hilang tetap ditampilkan supaya chat lama tidak lenyap.
            const profile = userSnapshot.exists()
                ? userSnapshot.val()
                : { uid: fUid, nama_lengkap: 'Pengguna tidak dikenal', username: '' };
            profile.mutual = mutualSnapshot.exists();
            tempFriends.push(profile);
        }
        state.friends = tempFriends;
        uiCallbacks.renderFriendList();
        startFriendPreviews(state, uiCallbacks);
    } catch (e) {
        console.error("Gagal memuat teman:", e);
    } finally {
        state.loadingFriends = false;
        uiCallbacks.updateFriendsLoading(false);
    }
}

// Mengirim permintaan pertemanan. Kontak baru masuk ke daftar kita dengan
// status "menunggu", dan pesan baru bisa dikirim setelah permintaan diterima.
export async function sendFriendRequest(state, searchUsername, uiCallbacks) {
    const target = searchUsername.trim().toLowerCase();
    if (!target) return;
    if (target === state.myUsername) {
        uiCallbacks.showModal('Peringatan', 'Anda tidak bisa menambahkan diri sendiri.');
        return;
    }

    try {
        const snapshot = await get(ref(db, 'usernames/' + target));
        if (!snapshot.exists()) {
            uiCallbacks.showModal('Tidak Ditemukan', 'Username tersebut tidak terdaftar.');
            return;
        }
        const targetUid = snapshot.val().uid;

        if (await isMutualFriend(state.myUid, targetUid)) {
            uiCallbacks.clearAddFriendInput();
            uiCallbacks.closeAddFriendModal();
            uiCallbacks.showToast('Kalian sudah berteman.');
            return;
        }

        // Bila dia sudah lebih dulu mengirim permintaan, langsung terima saja.
        const incomingSnap = await get(ref(db, `permintaan_pertemanan/${state.myUid}/${targetUid}`));
        if (incomingSnap.exists()) {
            await acceptFriendRequest(state, targetUid, uiCallbacks);
            uiCallbacks.clearAddFriendInput();
            uiCallbacks.closeAddFriendModal();
            return;
        }

        const updates = {};
        updates[`users/${state.myUid}/daftar_teman/${targetUid}`] = true;
        updates[`permintaan_pertemanan/${targetUid}/${state.myUid}`] = {
            waktu: new Date().toISOString()
        };
        await update(ref(db), updates);

        uiCallbacks.clearAddFriendInput();
        uiCallbacks.closeAddFriendModal();
        await loadFriendList(state, uiCallbacks);
        uiCallbacks.showToast('Permintaan pertemanan terkirim.');
    } catch (e) {
        console.error("Gagal mengirim permintaan pertemanan:", e);
        uiCallbacks.showModal('Error', errorMessage(e, 'Permintaan pertemanan'));
    }
}

export async function acceptFriendRequest(state, fromUid, uiCallbacks) {
    try {
        const updates = {};
        updates[`users/${state.myUid}/daftar_teman/${fromUid}`] = true;
        // Hapus dari inbox sendiri, sekaligus bersihkan permintaan balik bila ada.
        updates[`permintaan_pertemanan/${state.myUid}/${fromUid}`] = null;
        updates[`permintaan_pertemanan/${fromUid}/${state.myUid}`] = null;
        await update(ref(db), updates);

        await loadFriendList(state, uiCallbacks);
        uiCallbacks.showToast('Permintaan pertemanan diterima.');
    } catch (e) {
        console.error("Gagal menerima permintaan:", e);
        uiCallbacks.showModal('Error', errorMessage(e, 'Menerima permintaan'));
    }
}

export async function rejectFriendRequest(state, fromUid, uiCallbacks) {
    try {
        await set(ref(db, `permintaan_pertemanan/${state.myUid}/${fromUid}`), null);
        uiCallbacks.showToast('Permintaan pertemanan dihapus.');
    } catch (e) {
        console.error("Gagal menghapus permintaan:", e);
        uiCallbacks.showModal('Error', errorMessage(e, 'Menghapus permintaan'));
    }
}

// Membatalkan permintaan yang kita kirim (sebelum diterima lawan).
export async function cancelFriendRequest(state, friendUid, uiCallbacks) {
    try {
        const updates = {};
        updates[`users/${state.myUid}/daftar_teman/${friendUid}`] = null;
        updates[`permintaan_pertemanan/${friendUid}/${state.myUid}`] = null;
        await update(ref(db), updates);

        if (state.activeFriendUid === friendUid) {
            stopChatListener();
            state.activeFriendUid = null;
            state.activeFriendName = '';
            state.messages = [];
            uiCallbacks.renderActiveFriendHeader();
            uiCallbacks.renderMessages();
        }
        await loadFriendList(state, uiCallbacks);
        uiCallbacks.showToast('Permintaan pertemanan dibatalkan.');
    } catch (e) {
        console.error("Gagal membatalkan permintaan:", e);
        uiCallbacks.showModal('Error', errorMessage(e, 'Membatalkan permintaan'));
    }
}

export function selectFriend(state, friend, uiCallbacks) {
    state.activeFriendUid = friend.uid;
    state.activeFriendName = friend.nama_lengkap;
    state.activeFriendMutual = !!friend.mutual;

    // Sidebar -> chat selalu pindah halaman (pushState) karena kedua area
    // adalah halaman terpisah penuh layar di semua ukuran layar.
    if (state.view === 'sidebar') {
        history.pushState({view: 'chat'}, '');
        state.view = 'chat';
    }
    uiCallbacks.updateChatLayoutView();
    uiCallbacks.renderActiveFriendHeader();
    uiCallbacks.updateChatLockUI();
    uiCallbacks.resetSearch();

    bukaRoomChat(state, friend.uid, uiCallbacks);
}

export function handleBack(state, uiCallbacks) {
    if (state.view === 'chat') {
        history.back();
    }
}

export function bukaRoomChat(state, friendUid, uiCallbacks) {
    state.messages = [];
    state.loadingMessages = true;
    uiCallbacks.renderMessages(); // rendering shows loading spinner
    
    stopChatListener();

    const roomId = state.myUid < friendUid ? `${state.myUid}_${friendUid}` : `${friendUid}_${state.myUid}`;
    console.log("Membuka room:", roomId);
    activeChatRef = ref(db, `pesan_pribadi/${roomId}`);

    onValue(activeChatRef, (snapshot) => {
        console.log("Snapshot diterima dari Firebase:", snapshot.exists());
        state.loadingMessages = false;

        if (snapshot.exists()) {
            const data = snapshot.val();
            console.log("Data pesan ditemukan:", Object.keys(data).length, "pesan");
            const temp = [];
            Object.keys(data).forEach(key => {
                const msg = data[key];
                // Lewati node yang bukan pesan (mis. sisa data lama seperti
                // 'peserta'/'pesan') agar tidak muncul bubble kosong.
                if (!msg || typeof msg !== 'object' || typeof msg.teks !== 'string') return;
                temp.push({ ...msg, id: key });
            });
            state.messages = temp;
        } else {
            console.log("Tidak ada pesan di room ini.");
            state.messages = [];
        }
        const wasNearBottom = uiCallbacks.renderMessages();
        if (wasNearBottom) uiCallbacks.scrollToBottom();
    }, (error) => {
        console.error("Firebase error:", error);
        if (state.currentPage !== 'auth') {
            uiCallbacks.showModal('Error Koneksi', 'Gagal memuat pesan: ' + error.message);
        }
        state.loadingMessages = false;
        uiCallbacks.renderMessages();
    });
}

export function sendMessage(state, chatInputText, uiCallbacks) {
    const text = chatInputText.trim();
    if (!text || !activeChatRef) return;

    // Pesan hanya boleh dikirim setelah permintaan pertemanan diterima.
    // Rules juga menolak tulisan ini, jadi cek di sini hanya untuk UX.
    if (!state.activeFriendMutual) {
        uiCallbacks.showToast('Tunggu permintaan pertemanan disetujui dulu ya.');
        return;
    }
    
    const msgData = {
        pengirimUid: state.myUid,
        penerimaUid: state.activeFriendUid,
        teks: text,
        waktu: new Date().toISOString()
    };

    if (state.replyingTo) {
        msgData.balasKe = state.replyingTo;
        state.replyingTo = null;
        uiCallbacks.updateReplyPreview();
    }

    // Firebase sempat menampilkan pesan secara lokal lalu membatalkannya bila
    // server menolak (rules). Tangani penolakan itu agar tidak senyap.
    push(activeChatRef, msgData)
        .then(() => {
            uiCallbacks.scrollToBottom();
        })
        .catch((error) => {
            console.error("Gagal mengirim pesan:", error);
            uiCallbacks.setChatInputText(text); // kembalikan teks agar tidak hilang
            const denied = error && error.code === 'PERMISSION_DENIED';
            uiCallbacks.showModal(
                'Pesan Gagal Terkirim',
                denied
                    ? 'Server menolak pesan ini. Pastikan permintaan pertemanan sudah diterima kedua pihak, lalu coba lagi.'
                    : 'Pesan tidak terkirim: ' + (error && error.message ? error.message : 'kesalahan tidak diketahui')
            );
        });
    uiCallbacks.clearChatInput();
}

export async function clearChat(state, uiCallbacks) {
    const roomId = getCurrentRoomId(state);
    if (!roomId) return;
    uiCallbacks.showModal('Hapus Chat', 'Apakah Anda yakin ingin menghapus semua pesan di obrolan ini?', 'confirm', async () => {
        try {
            await set(ref(db, `pesan_pribadi/${roomId}`), null);
            state.messages = [];
            state.replyingTo = null;
            uiCallbacks.updateReplyPreview();
            uiCallbacks.renderMessages();
            uiCallbacks.closeHeaderMenu();
        } catch (e) {
            uiCallbacks.showModal('Error', e.message);
        }
    });
}

export function deleteMessage(state, uiCallbacks) {
    const roomId = getCurrentRoomId(state);
    if (!state.selectedMsg || !roomId) return;
    
    // Proteksi: Hanya bisa hapus pesan sendiri
    if (state.selectedMsg.pengirimUid !== state.myUid) {
        uiCallbacks.showModal('Akses Ditolak', 'Anda hanya dapat menghapus pesan Anda sendiri.');
        uiCallbacks.closeMsgContextMenu();
        return;
    }

    const msgId = state.selectedMsg.id;
    uiCallbacks.showModal('Hapus Pesan', 'Apakah Anda yakin ingin menghapus pesan ini?', 'confirm', async () => {
        try {
            await set(ref(db, `pesan_pribadi/${roomId}/${msgId}`), null);
            uiCallbacks.closeMsgContextMenu();
            // Firebase listener will automatically handle sync, but let's filter locally just in case
            state.messages = state.messages.filter(m => m.id !== msgId);
            uiCallbacks.renderMessages();
        } catch (e) {
            uiCallbacks.showModal('Error', 'Gagal menghapus pesan.');
        }
    });
}

export function replyMessage(state, uiCallbacks) {
    if (!state.selectedMsg) return;
    state.replyingTo = {
        teks: state.selectedMsg.teks,
        pengirim: state.selectedMsg.pengirimUid === state.myUid ? 'Anda' : state.activeFriendName
    };
    uiCallbacks.updateReplyPreview();
    uiCallbacks.closeMsgContextMenu();
}

export async function addReaction(state, emoji, uiCallbacks) {
    const roomId = getCurrentRoomId(state);
    if (!state.selectedMsg || !roomId) return;
    const msgId = state.selectedMsg.id;

    // Baca reaksi terbaru dari state (selectedMsg bisa basi bila snapshot baru masuk)
    const current = state.messages.find(m => m.id === msgId);
    const currentReaction = current ? current.reaksi : state.selectedMsg.reaksi;

    // Klik emoji yang sama akan menghapus reaksi (toggle off)
    const newReaction = currentReaction === emoji ? null : emoji;

    try {
        await set(ref(db, `pesan_pribadi/${roomId}/${msgId}/reaksi`), newReaction);
        uiCallbacks.closeMsgContextMenu();
        // Firebase onValue listener akan merender ulang; update lokal sebagai cadangan:
        state.messages = state.messages.map(m =>
            m.id === msgId ? { ...m, reaksi: newReaction } : m
        );
        uiCallbacks.renderMessages();
    } catch (e) {
        uiCallbacks.showModal('Error', 'Gagal mengubah reaksi.');
    }
}

export function getCurrentRoomId(state) {
    if (!state.activeFriendUid) return null;
    return getRoomId(state.myUid, state.activeFriendUid);
}
