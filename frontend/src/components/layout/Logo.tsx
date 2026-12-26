import { Link } from "react-router-dom";

export function Logo() {
  return (
    <Link
      to="/"
      className="mr-3 rounded-sm text-base font-semibold whitespace-nowrap text-nav-fg nav-focus-ring hover:text-nav-fg"
      aria-label="База расценок ГП — на главную"
    >
      База&nbsp;расценок&nbsp;ГП
    </Link>
  );
}
