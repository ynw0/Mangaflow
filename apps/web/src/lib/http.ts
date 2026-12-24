import axios from "axios";
import type { AxiosRequestConfig } from "axios";

type HttpRequestConfig = Pick<AxiosRequestConfig, "data" | "headers" | "params" | "signal" | "timeout"> & {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
};
type HttpResponse<T> = { code: number; data: T; message?: string };

export const adminPath = "";

export default async function http<T>(config: HttpRequestConfig): Promise<T> {
  if (!/^\/api\/[a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)*$/.test(config.url)) throw new Error("请求必须使用本地接口路径");
  try {
    const { data } = await axios.request<HttpResponse<T>>({
      timeout: 25000,
      ...config,
      headers: { ...config.headers, "x-toonflow-workspace": "1" },
    });
    if (!data || typeof data.code !== "number") throw new Error("接口响应格式不正确");
    if (data.code !== 200) throw Object.assign(new Error(data.message || "请求失败"), { status: data.code });
    return data.data;
  } catch (error) {
    if (axios.isCancel(error) || !axios.isAxiosError(error)) throw error;
    const message = error.response?.data && typeof error.response.data === "object" && "message" in error.response.data
      ? String((error.response.data as { message?: unknown }).message || error.message)
      : error.message;
    throw Object.assign(new Error(message), { status: error.response?.status });
  }
}
