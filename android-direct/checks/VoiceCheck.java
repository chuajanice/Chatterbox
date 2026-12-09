package org.chatterbox.direct;

import java.util.ArrayDeque;
import java.util.UUID;

public final class VoiceCheck {
    static final class Phone implements VoiceCall.Events {
        final VoiceCall call = new VoiceCall(this);
        final ArrayDeque<String[]> signals = new ArrayDeque<>();
        public void signal(String action, String id) { signals.add(new String[]{action, id}); }
        public void changed(VoiceCall.State state, String label) { }
        void deliver(Phone peer) {
            String[] frame = signals.remove();
            peer.call.receive(frame[0], frame[1]);
        }
        void check(VoiceCall.State state) {
            if (call.state != state) throw new AssertionError("Expected " + state + ", got " + call.state);
        }
    }
    public static void main(String[] args) {
        Phone a = new Phone(), b = new Phone();
        a.call.dial(); a.deliver(b);
        b.check(VoiceCall.State.INCOMING);
        b.call.end("decline"); b.deliver(a);
        a.check(VoiceCall.State.IDLE);
        a.call.dial(); a.deliver(b);
        b.call.accept(); b.deliver(a);
        a.check(VoiceCall.State.ACTIVE); b.check(VoiceCall.State.ACTIVE);
        a.call.receive("end", UUID.randomUUID().toString());
        a.check(VoiceCall.State.ACTIVE);
        a.call.end("hangup"); a.deliver(b);
        a.check(VoiceCall.State.IDLE); b.check(VoiceCall.State.IDLE);
        a.call.dial(); b.call.dial(); a.deliver(b); b.deliver(a); a.deliver(b); b.deliver(a);
        a.check(VoiceCall.State.IDLE); b.check(VoiceCall.State.IDLE);
        b.call.dial(); b.deliver(a); b.call.end("timeout"); b.deliver(a);
        a.check(VoiceCall.State.IDLE); b.check(VoiceCall.State.IDLE);
        b.call.dial(); b.deliver(a); a.call.reset("link lost"); b.call.reset("link lost");
        a.check(VoiceCall.State.IDLE); b.check(VoiceCall.State.IDLE);
        System.out.println("PASS accept, decline, hangup, stale call ID, simultaneous dialing, timeout transition and link reset");
    }
}
