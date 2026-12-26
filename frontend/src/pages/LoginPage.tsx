import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useLogin } from "@/hooks/useAuth";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui-domain/Button";

/**
 * Страница входа в систему.
 * После успешного логина перенаправляет на главную.
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const login = useLogin();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    try {
      await login.mutateAsync({ email, password });
      navigate("/", { replace: true });
    } catch {
      // ошибка отображается через login.isError ниже
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-page p-4">
      <div className="w-full max-w-sm rounded-xl border border-border-default bg-surface p-8 shadow-sm">
        <h1 className="mb-1 text-2xl font-semibold text-fg">
          База расценок ГП
        </h1>
        <p className="mb-6 text-sm text-fg-secondary">
          Войдите в систему
        </p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="email">Эл. почта</Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.ru"
              required
              autoComplete="email"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="password">Пароль</Label>
            <Input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              autoComplete="current-password"
            />
          </div>

          {login.isError && (
            <p
              role="alert"
              className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger-text"
            >
              Неверный email или пароль
            </p>
          )}

          <Button type="submit" disabled={login.isPending} className="mt-2 w-full">
            {login.isPending ? "Вход…" : "Войти"}
          </Button>
        </form>
      </div>
    </div>
  );
}
