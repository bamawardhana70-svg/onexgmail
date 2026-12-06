/* Konfigurasi ONEX. Isi firebase dengan nilai dari:
   Firebase Console → Project settings → General → Your apps → Web app → SDK setup and configuration.
   Nilai ini aman berada di sisi klien; keamanan data dijaga oleh firestore.rules. */
window.ONEX_CONFIG = {
  // Satu-satunya akun Google yang boleh membuka owner.html.
  // Samakan juga dengan alamat email di firestore.rules.
  ownerEmail: 'bamawardhana70@gmail.com',

  firebase: {
    apiKey: 'AIzaSyBg_JsarCJ_r0SuyiEf21f2-ntwcg8wePA',
    authDomain: 'onexbybaxdev.firebaseapp.com',
    projectId: 'onexbybaxdev',
    appId: '1:261921026641:web:fc9a965dea5f298abbfe70'
    // storageBucket sengaja tidak dipakai: ONEX tidak menggunakan Firebase Storage.
  }
};
