import { z } from 'zod';
export declare const SignalingMessageSchema: z.ZodDiscriminatedUnion<[z.ZodObject<{
    type: z.ZodLiteral<"reattach">;
    code: z.ZodString;
    role: z.ZodEnum<{
        receiver: "receiver";
        sender: "sender";
    }>;
    token: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"recover">;
    payload: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"session-reset">;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"create-session">;
    senderName: z.ZodOptional<z.ZodString>;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"join-session">;
    code: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"offer">;
    sdp: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"answer">;
    sdp: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"ice-candidate">;
    candidate: z.ZodObject<{
        candidate: z.ZodString;
        sdpMLineIndex: z.ZodNullable<z.ZodNumber>;
        sdpMid: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"public-key">;
    publicKey: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"discovery:announce">;
    device: z.ZodObject<{
        id: z.ZodOptional<z.ZodString>;
        name: z.ZodString;
        type: z.ZodString;
        model: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"discovery:list">;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"discovery:invite">;
    targetId: z.ZodString;
    code: z.ZodString;
    senderName: z.ZodOptional<z.ZodString>;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodLiteral<"session-cancel">;
}, z.core.$strip>], "type">;
export type SignalingMessage = z.infer<typeof SignalingMessageSchema>;
export declare function validateMessage(message: unknown): z.ZodSafeParseResult<{
    type: "create-session";
    senderName?: string | undefined;
} | {
    type: "join-session";
    code: string;
} | {
    type: "offer";
    sdp: string;
} | {
    type: "answer";
    sdp: string;
} | {
    type: "ice-candidate";
    candidate: {
        candidate: string;
        sdpMLineIndex: number | null;
        sdpMid: string | null;
    };
} | {
    type: "public-key";
    publicKey: string;
} | {
    type: "discovery:announce";
    device: {
        id?: string | undefined;
        name: string;
        type: string;
        model?: string | undefined;
    };
} | {
    type: "discovery:list";
} | {
    type: "discovery:invite";
    targetId: string;
    code: string;
    senderName?: string | undefined;
} | {
    type: "session-cancel";
} | {
    type: "reattach";
    code: string;
    role: "receiver" | "sender";
    token: string;
} | {
    type: "recover";
    payload: string;
} | {
    type: "session-reset";
}>;
export type ServerMessage = {
    type: 'session-created';
    code: string;
    expiresIn: number;
} | {
    type: 'session-joined';
    code: string;
    senderName?: string;
} | {
    type: 'peer-joined';
} | {
    type: 'peer-disconnected';
} | {
    type: 'offer';
    sdp: string;
} | {
    type: 'answer';
    sdp: string;
} | {
    type: 'ice-candidate';
    candidate: RTCIceCandidateInit;
} | {
    type: 'error';
    error: string;
};
//# sourceMappingURL=message.d.ts.map