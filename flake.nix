{
  description = "x2dl";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs =
    { nixpkgs, ... }:
    let
      inherit (nixpkgs) lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      version = "0.1.0";
    in
    {
      packages = lib.genAttrs systems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          python = pkgs.python3.withPackages (
            ps: with ps; [
              alembic
              asyncpg
              bcrypt
              celery
              fastapi
              httptools
              psycopg2
              pydantic
              pydantic-settings
              pyjwt
              python-multipart
              redis
              slowapi
              sqlalchemy
              uvicorn
              uvloop
              yt-dlp
            ]
          );
        in
        {
          backend = pkgs.stdenv.mkDerivation {
            pname = "x2dl-backend";
            inherit version;
            src = ./backend/app;
            nativeBuildInputs = [ pkgs.makeWrapper ];
            dontBuild = true;
            installPhase = ''
              runHook preInstall
              mkdir -p $out/lib/x2dl
              cp -r . $out/lib/x2dl/app
              makeWrapper ${python}/bin/uvicorn $out/bin/x2dl-api \
                --prefix PYTHONPATH : $out/lib/x2dl \
                --add-flags app.main:app
              makeWrapper ${python}/bin/celery $out/bin/x2dl-celery \
                --prefix PYTHONPATH : $out/lib/x2dl \
                --prefix PATH : ${lib.makeBinPath [ pkgs.ffmpeg-headless ]} \
                --add-flags "-A app.worker.celery_app"
              runHook postInstall
            '';
          };

          web = pkgs.buildNpmPackage {
            pname = "x2dl-web";
            inherit version;
            src = ./frontend;
            npmDepsHash = "sha256-EVFxQAP3QMI58FnUkPL8aFmUot6d03HbWYIJWAKD4hM=";
            env.VITE_ENABLE_TEST_SUITE = "false";
            installPhase = ''
              runHook preInstall
              cp -r dist $out
              runHook postInstall
            '';
          };
        }
      );
    };
}
