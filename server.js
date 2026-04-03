require('dotenv').config(); // .env dosyasındaki ortam değişkenlerini yükler
const express = require('express'); // Express.js kütüphanesini dahil eder HTTP sunucusu için
const bodyParser = require('body-parser'); // HTTP istek gövdesini ayrıştırmak için kullanılır
const { WebClient } = require('@slack/web-api'); // Slack API mesaj göndermek için
const winston = require('winston'); // Loglama işlemleri için kullanılır
const crypto = require('crypto'); // Zoom webhook doğrulaması için kriptografik kütüphane
const db = require('./firebaseConfig'); // Firebase Admin SDK yapılandırması Firestore ile iletişim
const axios = require('axios'); // HTTP istekleri göndermek için kullanılır

const app = express(); // Express.js uygulamasını oluşturur
const PORT = process.env.PORT || 3000; // Port numarasını ortam değişkeni

const slackClient = new WebClient(process.env.SLACK_BOT_TOKEN); // Slack API için istemci oluşturma
const SLACK_CHANNEL = process.env.SLACK_CHANNEL; // Slack kanalını ortam değişkeninden alır

// Winston loglama yapılandırması
const logger = winston.createLogger({
    level: 'info', // Log seviyesi: "info"
    format: winston.format.json(), // Log formatı JSON
    transports: [
        new winston.transports.File({ filename: 'error.log', level: 'error' }), // Hataları "error.log" dosyasına kaydeder
        new winston.transports.File({ filename: 'combined.log' }), // Tüm logları "combined.log" dosyasına kaydeder
    ],
});

// Geliştirme ortamında logları konsola yazdırır
if (process.env.NODE_ENV !== 'production') {
    logger.add(new winston.transports.Console({
        format: winston.format.simple(), // Konsola basit formatta log yazar
    }));
}

// Gelen HTTP isteklerini JSON formatında işler
app.use(bodyParser.json({
    verify: (req, res, buf) => {
        req.rawBody = buf.toString(); // Zoom imzası doğrulaması için ham gövdeyi saklar
    }
}));

// Zoom webhooks için imza doğrulama fonksiyonu
function verifyZoomSignature(req) {
    const zoomSignature = req.headers['x-zm-signature']; // Zoom tarafından gönderilen imza
    const secret = process.env.ZOOM_SECRET_TOKEN; // Zoom için gizli anahtar
    const timestamp = req.headers['x-zm-request-timestamp']; // İsteğin zaman damgası

    // Ham gövdeyi ve zaman damgasını kullanarak HMAC-SHA256 ile imza oluşturur
    const message = `v0:${timestamp}:${req.rawBody}`;
    const hashForVerify = `v0=${crypto
        .createHmac('sha256', secret)
        .update(message)
        .digest('hex')}`;

    logger.info(`Zoom Signature: ${zoomSignature}`); // Gelen imzayı loglar
    logger.info(`Calculated Signature: ${hashForVerify}`); // Hesaplanan imzayı loglar

    return zoomSignature === hashForVerify; // İmzalar eşleşiyorsa true döner
}

// Zoom webhook'larını işlemek için ana fonksiyon
async function processZoomWebhook(req, res) {
    try {
        logger.info(`Webhook request received: ${JSON.stringify(req.body)}`); // Gelen webhook isteğini loglar
        if (!verifyZoomSignature(req)) { // İmza doğrulaması başarısızsa
            logger.error('Invalid signature'); // Hata loglar
            return res.status(400).send('Invalid signature'); // HTTP 400 döner
        }

        const { event, payload } = req.body; // Gelen isteğin türü ve içeriğini ayrıştırır
        const meetingID = payload.object.id; // Toplantı kimliği
        let message = ''; // Slack'e gönderilecek mesaj

        logger.info(`Zoom event received: ${event} for meeting ID: ${meetingID}`); // Toplantı etkinliğini loglar

        // Gelen Zoom etkinliğine göre işlem yapar
        switch (event) {
            case 'meeting.started': // Toplantı başlatıldığında
                try {
                    const meetingRef = db.collection('meetings').doc(meetingID); // Firestore'da toplantı referansı oluşturur
                    const doc = await meetingRef.get(); // Veritabanında toplantıyı kontrol eder
                    if (!doc.exists) { // Toplantı kaydı yoksa
                        message = `🟢 Toplantı başladı: ID - ${meetingID}\nLink: https://zoom.us/j/${meetingID}`; // Link içeren mesaj
                        await meetingRef.set({ created_at: new Date() }); // Toplantıyı Firestore'a kaydeder
                        logger.info(`Meeting ID ${meetingID} veritabanına eklendi.`); // Log yazar
                    } else {
                        message = `🟢 Toplantı başladı: ID - ${meetingID}`; // Link içermeyen mesaj
                    }
                } catch (error) {
                    logger.error(`Firestore yazma hatası: ${error.message}`); // Hata loglar
                    res.status(500).send('Firestore yazma hatası');
                    return;
                }

                if (message) {
                    logger.info(`Slack mesajı gönderiliyor: ${message}`); // Slack'e gönderilecek mesajı loglar
                    await sendSlackMessage(message); // Slack'e mesaj gönderir
                }
                res.status(200).send('✅ Webhook Alındı'); // Başarıyla alındığını bildirir
                break;

            case 'meeting.ended': // Toplantı sona erdiğinde
                message = `🔴 Toplantı bitti: ID - ${meetingID}`; // Toplantı bitti mesajı
                logger.info(`Slack mesajı gönderiliyor: ${message}`); // Mesajı loglar
                await sendSlackMessage(message); // Slack'e mesaj gönderir
                res.status(200).send('✅ Webhook Alındı');
                break;

            case 'meeting.participant_joined': // Katılımcı toplantıya katıldığında
                message = `👤 ${payload.object.participant.user_name} toplantıya katıldı (ID: ${meetingID})`; // Katılım mesajı
                logger.info(`Katılım mesajı hazırlanıyor: ${message}`); // Mesajı loglar
                await sendSlackMessage(message); // Slack'e mesaj gönderir
                res.status(200).send('✅ Webhook Alındı');
                break;

            case 'meeting.participant_left': // Katılımcı toplantıdan ayrıldığında
                message = `🚪 ${payload.object.participant.user_name} toplantıdan ayrıldı (ID: ${meetingID})`; // Ayrılma mesajı
                logger.info(`Ayrılma mesajı hazırlanıyor: ${message}`); // Mesajı loglar
                await sendSlackMessage(message); // Slack'e mesaj gönderir
                res.status(200).send('✅ Webhook Alındı');
                break;

            default: // Bilinmeyen etkinlik türü
                res.status(400).send('Bilinmeyen event türü');
                break;
        }
    } catch (error) {
        logger.error('Hata:', error); // Genel hata loglar
        res.status(500).send('Hata oluştu');
    }
}

// Slack'e mesaj gönderen yardımcı fonksiyon
async function sendSlackMessage(message) {
    try {
        await axios.post('https://slack.com/api/chat.postMessage', {
            channel: SLACK_CHANNEL, // Mesajın gönderileceği kanal
            text: message, // Mesaj içeriği
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.SLACK_BOT_TOKEN}`, // Slack bot tokeni
                'Content-Type': 'application/json', // Gönderim formatı
                'User-Agent': 'Mozilla/5.0' // Kullanıcı ajanı başlığı
            }
        });
        logger.info('Mesaj gönderildi:', message); // Başarıyla gönderilen mesajı loglar
    } catch (error) {
        logger.error('Slack mesaj gönderme hatası:', error); // Hata loglar
    }
}

// Sunucu çalıştırılır ve test mesajı gönderilir
app.listen(PORT, () => {
    console.log(`Server ${PORT} portunda çalışıyor.`); // Sunucu başlangıcını loglar
});
