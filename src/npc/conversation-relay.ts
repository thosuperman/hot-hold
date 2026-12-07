/**
 * Typed Twilio ConversationRelay WebSocket protocol messages.
 * Reference: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
 */
export type ConversationRelayInboundMessage =
  | {
      type: "setup";
      sessionId: string;
      accountSid: string;
      callSid: string;
      from?: string;
      to?: string;
      customParameters?: Record<string, string>;
    }
  | {
      type: "prompt";
      voicePrompt: string;
      lang?: string;
      last?: boolean;
    }
  | {
      type: "dtmf";
      digit: string;
    }
  | {
      type: "interrupt";
      utteranceUntilInterrupt: string;
      durationUntilInterruptMs: number;
    }
  | {
      type: "error";
      description: string;
    };

export type ConversationRelayOutboundMessage =
  | {
      type: "text";
      token: string;
      last: boolean;
      interruptible?: boolean;
      preemptible?: boolean;
    }
  | {
      type: "config";
      interruptible?: "none" | "speech" | "dtmf" | "any";
      dtmfDetection?: boolean;
      reportInputDuringAgentSpeech?: "none" | "speech" | "dtmf" | "any";
    }
  | {
      type: "end";
      handoffData?: string;
    };

export interface ConversationRelayConnection {
  send(message: ConversationRelayOutboundMessage): void;
  close(): void;
}
