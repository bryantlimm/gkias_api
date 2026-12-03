// Local development only. Vercel never runs this file.
import 'dotenv/config'; // loads .env (must stay the first import)
import app from './index';

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`gkias-api listening on http://localhost:${port}`);
});
