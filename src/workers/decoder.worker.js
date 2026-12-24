/** Runs a script's own string decoder and sends back the result. Loaded as text by utils/decoderSandbox.ts. */
((self) => {
  const { eval: evaluate, String } = self;
  const send = self.postMessage.bind(self);
  self.onmessage = ({ data: { code } }) => {
    try {
      send({ value: evaluate(code) });
    } catch (e) {
      send({ error: String(e?.message ?? e) });
    }
  };
})(self);
