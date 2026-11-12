import { Request, Response, NextFunction } from 'express';
import SupportRequest from '../models/Support.model';
import asyncHandler from '../middleware/asyncHandler';
import ApiError from '../utils/apiError';
import { createNotification } from './notification.controller';
import { emitToAdmin, SocketEvents } from '../config/socket';

// @desc    Submit a new support request
// @route   POST /api/v1/support/request
// @access  Private
export const submitRequest = asyncHandler(async (req: any, res: Response, _next: NextFunction) => {
    const { subject, category, description, priority } = req.body;

    const request = await SupportRequest.create({
        user: req.user._id,
        subject,
        category,
        description,
        priority: priority || 'Medium',
    });

    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, {
        type: 'new_support_ticket',
        ticketId: request._id,
        subject: request.subject,
        priority: request.priority,
        category: request.category,
    });

    res.status(201).json({
        status: 'success',
        message: 'Support request submitted successfully',
        data: {
            request,
        },
    });
});

// @desc    Get all support requests (User's own requests)
// @route   GET /api/v1/support/my-requests
// @access  Private
export const getMyRequests = asyncHandler(async (req: any, res: Response, _next: NextFunction) => {
    const requests = await SupportRequest.find({ user: req.user._id }).sort('-createdAt');

    res.status(200).json({
        status: 'success',
        results: requests.length,
        data: {
            requests,
        },
    });
});

// @desc    Get all support requests (Admin only)
// @route   GET /api/v1/support/all-requests
// @access  Private/Admin
export const getAllRequests = asyncHandler(async (_req: Request, res: Response, _next: NextFunction) => {
    const requests = await SupportRequest.find().populate('user', 'name email phone avatar').sort('-createdAt');

    res.status(200).json({
        status: 'success',
        results: requests.length,
        data: {
            requests,
        },
    });
});

// @desc    Get single support request by ID
// @route   GET /api/v1/support/:id
// @access  Private
export const getRequestById = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
    const request = await SupportRequest.findById(req.params.id)
        .populate('user', 'name email phone avatar createdAt')
        .populate('responses.sender', 'name email avatar role');

    if (!request) {
        return next(ApiError.notFound('No support request found with that ID'));
    }

    const isAdmin = req.user.role === 'admin';
    const isOwner = String(request.user._id || request.user) === String(req.user._id);

    if (!isAdmin && !isOwner) {
        return next(ApiError.forbidden('You do not have permission to view this support ticket'));
    }

    res.status(200).json({
        status: 'success',
        data: {
            request,
        },
    });
});

// @desc    Update support request status & priority (Admin only)
// @route   PATCH /api/v1/support/:id
// @access  Private/Admin
export const updateRequestStatus = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
    const { status, priority, adminNotes } = req.body;

    const updateFields: any = {};
    if (status) updateFields.status = status;
    if (priority) updateFields.priority = priority;
    if (adminNotes !== undefined) updateFields.adminNotes = adminNotes;

    const request = await SupportRequest.findByIdAndUpdate(
        req.params.id,
        updateFields,
        { new: true, runValidators: true }
    ).populate('user', 'name email phone');

    if (!request) {
        return next(ApiError.notFound('No support request found with that ID'));
    }

    // Send notification to customer if status changed
    if (status && request.user) {
        await createNotification(
            String((request.user as any)._id || request.user),
            'system',
            `Support Ticket Updated: #${String(request._id).slice(-6).toUpperCase()}`,
            `Your support ticket status has been marked as "${status}".`,
            { ticketId: request._id, status }
        );
    }

    res.status(200).json({
        status: 'success',
        data: {
            request,
        },
    });
});

// @desc    Reply to a support request thread
// @route   POST /api/v1/support/:id/reply
// @access  Private
export const replyToRequest = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
    const { message, status } = req.body;

    if (!message || !message.trim()) {
        return next(ApiError.badRequest('Message content is required to post a reply'));
    }

    const request = await SupportRequest.findById(req.params.id).populate('user', 'name email');
    if (!request) {
        return next(ApiError.notFound('No support request found with that ID'));
    }

    const isAdmin = req.user.role === 'admin';
    const isOwner = String(request.user._id || request.user) === String(req.user._id);

    if (!isAdmin && !isOwner) {
        return next(ApiError.forbidden('You do not have permission to reply to this ticket'));
    }

    const senderRole = isAdmin ? 'admin' : 'user';
    const senderName = req.user.name || (isAdmin ? 'Support Specialist' : 'Customer');

    request.responses.push({
        sender: req.user._id,
        senderRole,
        senderName,
        message: message.trim(),
        createdAt: new Date(),
    });

    if (status) {
        request.status = status;
    } else if (isAdmin && request.status === 'Pending') {
        request.status = 'In Progress';
    }

    await request.save();

    // If Admin replied, notify user
    if (isAdmin && request.user) {
        await createNotification(
            String((request.user as any)._id || request.user),
            'system',
            `New Reply on Ticket #${String(request._id).slice(-6).toUpperCase()}`,
            `Support Team: "${message.slice(0, 100)}..."`,
            { ticketId: request._id }
        );
    }

    res.status(200).json({
        status: 'success',
        message: 'Reply sent successfully',
        data: {
            request,
        },
    });
});
