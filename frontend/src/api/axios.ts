// src/api/axios.js
import axios from "axios";
import { useAuthStore } from "../stores/auth";
import router from "../router";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL,
});

// リフレッシュトークンは 1 回使うと無効になる。同時に 401 になったリクエストが
// それぞれ /refresh を呼ぶと 2 本目以降が失敗するので、実行中のものを共有する
let refreshing: Promise<string> | null = null;

const refreshAccessToken = () => {
  refreshing ??= axios
    .post(
      `${import.meta.env.VITE_API_BASE_URL}/refresh`,
      {},
      { withCredentials: true },
    )
    .then((res) => {
      const token: string = res.data.accessToken;
      useAuthStore().token = token;
      localStorage.setItem("token", token);
      return token;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
};

api.interceptors.request.use((config) => {
  const auth = useAuthStore();
  if (auth.token) {
    config.headers.Authorization = `Bearer ${auth.token}`;
  }
  return config;
});

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const auth = useAuthStore();
    const originalRequest = error.config;

    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const token = await refreshAccessToken();
        originalRequest.headers.Authorization = `Bearer ${token}`;
        return api(originalRequest);
      } catch (e) {
        auth.token = "";
        localStorage.removeItem("token");
        router.push("/"); // ログイン画面
      }
    }

    return Promise.reject(error);
  },
);

export default api;
