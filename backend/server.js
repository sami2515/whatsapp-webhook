import express from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import './config/env.js';
import connectDB from './config/db.js';
import { allowedOrigin, dashboardAllowed } from './config/access.js';
import messagesRouter from './routes/messages.js';
import { startOutboundWorker } from './services/outboundQueue.js';

const app = express();
const server = http.createServer(app);

const corsOptions = {
    origin(origin, callback) { callback(null, allowedOrigin(origin)); },
    methods: ['GET', 'POST', 'DELETE']
};
const io = new SocketIOServer(server, {
    cors: corsOptions,
    allowRequest(req, callback) { callback(null, allowedOrigin(req.headers.origin)); }
});

// Save io reference in Express app so controllers can emit events
app.set('io', io);
io.use((socket, next) => {
    if (dashboardAllowed(socket.handshake.auth?.password)) return next();
    next(new Error('Dashboard authentication required.'));
});

const PORT = process.env.PORT || 5000;
startOutboundWorker(io);

// Connect to MongoDB
connectDB();

// Middleware
app.use(cors(corsOptions));
app.use(express.json({
    limit: '1mb',
    verify(req, res, buffer) {
        if (req.path.endsWith('/webhook')) req.rawBody = buffer;
    }
}));
app.use(express.urlencoded({ extended: true }));

// Socket.io connection logging
io.on('connection', (socket) => {
    console.log(`[Socket.io] Client connected: ${socket.id}`);

    socket.on('disconnect', () => {
        console.log(`[Socket.io] Client disconnected: ${socket.id}`);
    });
});

// Routes - support both /api/messages and /api/whatsapp for full compatibility
app.use('/api/messages', messagesRouter);
app.use('/api/whatsapp', messagesRouter);

// Health check root route
app.get('/', (req, res) => {
    res.json({
        status: 'online',
        message: 'WhatsApp Live Chat Server is running with MongoDB & Cloudinary.',
        timestamp: new Date()
    });
});

server.listen(PORT, () => {
    console.log(`===============================================`);
    console.log(`🚀 Chat Server running on port ${PORT}`);
    console.log(`📡 Socket.io active for real-time frontend connection`);
    console.log(`📦 MongoDB & Cloudinary endpoints ready`);
    console.log(`===============================================`);
});
