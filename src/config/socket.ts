import { Server as SocketIOServer, Socket } from 'socket.io';
import { Server as HTTPServer } from 'http';
import { createAdapter } from '@socket.io/redis-adapter';
import jwt from 'jsonwebtoken';
import logger from '../utils/logger';
import User from '../models/User.model';
import { createRedisDuplicate } from './redis';
import { TokenPayload } from '../types';
import { isOriginAllowed } from '../utils/cors';

let io: SocketIOServer | null = null;

const normalizeAuthToken = (value?: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.toLowerCase().startsWith('bearer ')
        ? trimmed.slice('bearer '.length).trim()
        : trimmed;
};

const getBearerToken = (value?: string | string[]): string | undefined => {
    const header = Array.isArray(value) ? value[0] : value;
    if (!header || !header.toLowerCase().startsWith('bearer ')) return undefined;
    return header.slice('bearer '.length).trim() || undefined;
};

const getCookieToken = (cookieHeader?: string): string | undefined => {
    if (!cookieHeader) return undefined;
    const cookies = cookieHeader.split(';');
    for (const cookie of cookies) {
        const eqIdx = cookie.indexOf('=');
        if (eqIdx === -1) continue;
        const name = cookie.slice(0, eqIdx).trim();
        if (name !== 'jwt' && name !== 'auth-token') continue;
        const rawVal = cookie.slice(eqIdx + 1).trim();
        if (!rawVal) continue;
        try {
            return decodeURIComponent(rawVal);
        } catch {
            return rawVal;
        }
    }
    return undefined;
};

/**
 * Extract JWT from Socket.IO handshake auth payload, Authorization header, or cookies.
 */
export const extractSocketToken = (socket: Pick<Socket, 'handshake'>): string | undefined => {
    const authToken = normalizeAuthToken(socket.handshake.auth?.token);
    const headerToken = getBearerToken(socket.handshake.headers?.authorization);
    const cookieToken = getCookieToken(socket.handshake.headers?.cookie);
    return authToken || headerToken || cookieToken;
};

/**
 * Authenticate incoming Socket.IO handshake using JWT and active user verification.
 */
export const authenticateSocket = async (socket: Socket, next: (err?: Error) => void) => {
    try {
        const token = extractSocketToken(socket);

        if (!token) {
            logger.warn(
                `[Socket] Rejected unauthenticated connection (origin=${socket.handshake.headers?.origin || 'unknown'})`
            );
            return next(new Error('Unauthorized socket connection'));
        }

        const jwtSecret = process.env.JWT_SECRET;
        if (!jwtSecret) {
            logger.error('[Socket] JWT_SECRET is not configured');
            return next(new Error('Unauthorized socket connection'));
        }

        const decoded = jwt.verify(token, jwtSecret) as TokenPayload;
        if (decoded.purpose && decoded.purpose !== 'socket' && decoded.purpose !== 'access') {
            logger.warn(`[Socket] Rejected token with invalid purpose: ${decoded.purpose}`);
            return next(new Error('Unauthorized socket connection'));
        }

        const user = await User.findById(decoded.id).select('+active +passwordChangedAt role name');

        if (!user || !user.active || (decoded.iat && user.changedPasswordAfter(decoded.iat))) {
            logger.warn(`[Socket] Rejected user ${decoded.id}: inactive, missing, or password changed`);
            return next(new Error('Unauthorized socket connection'));
        }

        socket.data.user = {
            id: String(user._id),
            role: user.role,
            name: user.name,
        };

        return next();
    } catch (error: any) {
        logger.warn(`[Socket] Token verification failed: ${error?.name || 'Error'} - ${error?.message || ''}`);
        return next(new Error('Unauthorized socket connection'));
    }
};

const configureRedisAdapter = async (socketIO: SocketIOServer): Promise<void> => {
    const pubClient = await createRedisDuplicate('socket-pub');
    const subClient = await createRedisDuplicate('socket-sub');

    if (!pubClient || !subClient) {
        pubClient?.disconnect();
        subClient?.disconnect();
        logger.warn('Socket.IO Redis adapter unavailable — sockets are limited to this process');
        return;
    }

    socketIO.adapter(createAdapter(pubClient, subClient));
    logger.info('Socket.IO Redis adapter enabled');
};

export const initializeSocket = (httpServer: HTTPServer): SocketIOServer => {
    io = new SocketIOServer(httpServer, {
        cors: {
            origin: (origin, callback) => {
                if (isOriginAllowed(origin)) {
                    return callback(null, true);
                }
                return callback(new Error(`CORS blocked for origin: ${origin}`), false);
            },
            credentials: true,
            methods: ['GET', 'POST'],
        },
        transports: ['websocket', 'polling'],
        pingInterval: 25000,
        pingTimeout: 30000,
        maxHttpBufferSize: 1e6,
        connectTimeout: 20000,
        perMessageDeflate: false,
    });

    io.use(authenticateSocket);
    configureRedisAdapter(io).catch((error) => {
        logger.warn('Socket.IO Redis adapter setup failed:', error);
    });

    io.on('connection', (socket) => {
        const user = socket.data.user;
        socket.join(`user:${user.id}`);
        if (user.role === 'admin') {
            socket.join('admin');
        }
        logger.info(`Socket connected: ${socket.id} user:${user.id} role:${user.role}`);

        socket.on('disconnect', (reason) => {
            logger.info(`Socket disconnected: ${socket.id}, reason: ${reason}`);
        });

        socket.on('error', (error) => {
            logger.error(`Socket error: ${socket.id}`, error);
        });

        socket.on('join:admin', () => {
            if (user.role !== 'admin') {
                socket.emit('error', 'Unauthorized: admin role required');
                return;
            }
            socket.join('admin');
            logger.info(`Socket ${socket.id} joined admin room`);
        });

        socket.on('leave:admin', () => {
            socket.leave('admin');
            logger.info(`Socket ${socket.id} left admin room`);
        });

        socket.on('join:user', (userId: string) => {
            if (userId !== user.id && user.role !== 'admin') {
                socket.emit('error', 'Unauthorized: cannot join another user room');
                return;
            }
            socket.join(`user:${userId}`);
        });

        socket.on('leave:user', (userId: string) => {
            if (userId !== user.id && user.role !== 'admin') return;
            socket.leave(`user:${userId}`);
        });
    });

    logger.info('Socket.IO initialized successfully');
    return io;
};

export const getIO = (): SocketIOServer => {
    if (!io) {
        throw new Error('Socket.IO not initialized. Call initializeSocket first.');
    }
    return io;
};

export const emitToAdmin = (event: string, data: any) => {
    try {
        const socketIO = getIO();
        socketIO.to('admin').emit(event, data);
        logger.info(`Emitted ${event} to admin room`);
    } catch (error) {
        logger.error(`Failed to emit ${event} to admin:`, error);
    }
};

export const emitToUser = (userId: string, event: string, data: any) => {
    try {
        const socketIO = getIO();
        socketIO.to(`user:${userId}`).emit(event, data);
        logger.info(`Emitted ${event} to user:${userId}`);
    } catch (error) {
        logger.error(`Failed to emit ${event} to user ${userId}:`, error);
    }
};

export const emitToAll = (event: string, data: any) => {
    try {
        const socketIO = getIO();
        socketIO.emit(event, data);
        logger.info(`Emitted ${event} to all clients`);
    } catch (error) {
        logger.error(`Failed to emit ${event}:`, error);
    }
};

export enum SocketEvents {
    DASHBOARD_UPDATE = 'dashboard:update',
    ORDER_CREATED = 'order:created',
    ORDER_UPDATED = 'order:updated',
    ORDER_DELETED = 'order:deleted',
    PRODUCT_CREATED = 'product:created',
    PRODUCT_UPDATED = 'product:updated',
    PRODUCT_DELETED = 'product:deleted',
    USER_REGISTERED = 'user:registered',
    USER_UPDATED = 'user:updated',
    USER_DELETED = 'user:deleted',
    STOCK_LOW = 'stock:low',
}

export default { initializeSocket, getIO, emitToAdmin, emitToUser, emitToAll, SocketEvents };
