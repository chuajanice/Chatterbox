package org.chatterbox.direct;

import java.util.UUID;

// Confined to the activity thread. Every invitation and media stream has its own ID.
final class VoiceCall {
    enum State { IDLE, OUTGOING, INCOMING, ACTIVE }
    interface Events {
        void signal(String action, String id);
        void changed(State state, String label);
    }
    State state = State.IDLE;
    String id = "";
    private final Events events;
    VoiceCall(Events events) { this.events = events; }
    private void change(State next, String label) {
        state = next;
        if (next == State.IDLE) id = "";
        events.changed(next, label);
    }
    void dial() {
        if (state != State.IDLE) return;
        id = UUID.randomUUID().toString();
        events.signal("invite", id);
        change(State.OUTGOING, "Calling…");
    }
    void accept() {
        if (state != State.INCOMING) return;
        events.signal("accept", id);
        change(State.ACTIVE, "Voice call connected");
    }
    void end(String reason) {
        if (state == State.IDLE) return;
        events.signal(state == State.INCOMING ? "decline" : "end", id);
        reset(reason);
    }
    void reset(String reason) { change(State.IDLE, reason); }
    void receive(String action, String remote) {
        if (!remote.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")) return;
        if (action.equals("invite")) {
            if (state == State.IDLE) {
                id = remote;
                change(State.INCOMING, "Incoming voice call");
            } else if (!id.equals(remote)) events.signal("decline", remote);
        } else if (remote.equals(id)) {
            if (action.equals("accept") && state == State.OUTGOING) change(State.ACTIVE, "Voice call connected");
            else if (action.equals("end")) reset("Call ended");
            else if (action.equals("decline") && state == State.OUTGOING) reset("Call declined");
        }
    }
}
