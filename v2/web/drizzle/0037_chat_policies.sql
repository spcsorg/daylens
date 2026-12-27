-- Only the server's own connection reads or writes these. The app role gets no grant on either, so no signed-in person can see
-- who asked what it cost, or raise a cap.
ALTER TABLE chat_caps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE chat_calls ENABLE ROW LEVEL SECURITY;
