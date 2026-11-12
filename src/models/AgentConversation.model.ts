import mongoose, { Document, Schema } from "mongoose";

export interface IAgentMessage {
  role: "user" | "assistant" | "model" | "system";
  content: string;
  timestamp: Date;
}

export interface IAgentConversation extends Document {
  adminId: mongoose.Schema.Types.ObjectId;
  sessionId: string;
  messages: IAgentMessage[];
  businessContextNotes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const agentMessageSchema = new Schema<IAgentMessage>(
  {
    role: {
      type: String,
      enum: ["user", "assistant", "model", "system"],
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const agentConversationSchema = new Schema<IAgentConversation>(
  {
    adminId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    sessionId: {
      type: String,
      required: true,
      index: true,
      trim: true,
    },
    messages: [agentMessageSchema],
    businessContextNotes: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  }
);

// Compound index for rapid session lookups
agentConversationSchema.index({ adminId: 1, sessionId: 1 });
agentConversationSchema.index({ updatedAt: -1 });

const AgentConversation = mongoose.model<IAgentConversation>(
  "AgentConversation",
  agentConversationSchema
);

export default AgentConversation;

