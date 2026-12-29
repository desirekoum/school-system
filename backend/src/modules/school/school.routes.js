import { Router } from 'express';
import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';

/** School identity (name and logo) printed on the reports. Read by every signed-in user, edited with academics:write. */
const router = Router();

const MAX_LOGO_BYTES = 500 * 1024; // the frontend resizes the image first; stays under the 1 MB JSON limit
const MAX_NAME = 120;

// The content must match the declared type. SVG is refused: it can carry scripts.
const SIGNATURES = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
};

export function checkLogo(logo) {
  const m = typeof logo === 'string' && /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(logo);
  if (!m) throw new HttpError(400, 'The logo must be a PNG or JPEG image');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_LOGO_BYTES) throw new HttpError(400, 'The logo is too large (500 KB at most)');
  if (!SIGNATURES[m[1]](bytes)) throw new HttpError(400, 'The logo must be a PNG or JPEG image');
  return logo;
}

const profile = async () => (await query('SELECT name, logo FROM school_profile WHERE id = 1')).rows[0] ?? { name: '', logo: null };

router.get('/', async (req, res) => res.json(await profile()));

// logo: a data URL replaces it, null removes it, absent keeps the current one
router.put('/', async (req, res) => {
  const { name, logo } = req.body ?? {};
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Missing: name');
  if (name.trim().length > MAX_NAME) throw new HttpError(400, `The school name is too long (${MAX_NAME} characters at most)`);
  if (logo === undefined) await query('UPDATE school_profile SET name = $1 WHERE id = 1', [name.trim()]);
  else await query('UPDATE school_profile SET name = $1, logo = $2 WHERE id = 1', [name.trim(), logo === null ? null : checkLogo(logo)]);
  res.json(await profile());
});

export default router;
