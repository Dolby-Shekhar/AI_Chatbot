# Follow-up improvements

- Add account recovery and a secure password reset workflow.
- Add paginated conversation history for long-running sessions.
- Replace chunked response delivery with provider-native token streaming.
- Add a real image-understanding provider before advertising image analysis support.
- Consider moving account and conversation storage to a managed database for horizontal
  scaling; the current local-file storage is intended for a single persistent instance.
