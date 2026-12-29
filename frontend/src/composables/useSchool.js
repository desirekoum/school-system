import { ref } from 'vue';
import { schoolApi } from '../api/http';

/** School name and logo shown on every report, shared by the whole app (loaded by App.vue after sign-in). */
const school = ref({ name: '', logo: null });

export function useSchool() {
  const loadSchool = async () => { school.value = await schoolApi.get(); };
  const saveSchool = async (data) => { school.value = await schoolApi.save(data); };
  return { school, loadSchool, saveSchool };
}
