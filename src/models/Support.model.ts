import mongoose, { Document, Schema } from 'mongoose';

export interface ISupportResponse {
    _id?: mongoose.Types.ObjectId;
    sender: mongoose.Types.ObjectId;
    senderRole: 'user' | 'admin';
    senderName: string;
    message: string;
    createdAt: Date;
}

export interface ISupportRequest extends Document {
    user: mongoose.Types.ObjectId;
    subject: string;
    category: 'Order Issues' | 'Payment Issues' | 'Account & Login' | 'General Queries';
    description: string;
    status: 'Pending' | 'In Progress' | 'Resolved' | 'Closed';
    priority: 'Low' | 'Medium' | 'High' | 'Urgent';
    attachments?: string[];
    adminNotes?: string;
    responses: ISupportResponse[];
    createdAt: Date;
    updatedAt: Date;
}

const SupportResponseSchema: Schema = new Schema({
    sender: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    senderRole: {
        type: String,
        enum: ['user', 'admin'],
        required: true,
    },
    senderName: {
        type: String,
        required: true,
    },
    message: {
        type: String,
        required: true,
    },
    createdAt: {
        type: Date,
        default: Date.now,
    },
});

const SupportRequestSchema: Schema = new Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
        subject: {
            type: String,
            required: [true, 'Please provide a subject for your request'],
            trim: true,
        },
        category: {
            type: String,
            enum: ['Order Issues', 'Payment Issues', 'Account & Login', 'General Queries'],
            required: true,
        },
        description: {
            type: String,
            required: [true, 'Please provide a detailed description'],
        },
        status: {
            type: String,
            enum: ['Pending', 'In Progress', 'Resolved', 'Closed'],
            default: 'Pending',
        },
        priority: {
            type: String,
            enum: ['Low', 'Medium', 'High', 'Urgent'],
            default: 'Medium',
        },
        attachments: [String],
        adminNotes: {
            type: String,
        },
        responses: {
            type: [SupportResponseSchema],
            default: [],
        },
    },
    {
        timestamps: true,
    }
);

export default mongoose.model<ISupportRequest>('SupportRequest', SupportRequestSchema);
