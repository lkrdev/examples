const fs = require("fs");
const path = require("path");
const webpack = require("webpack");

const pyodideVersion = fs
  .readFileSync(path.resolve(__dirname, "../../.pyodide-version"), "utf8")
  .trim();
const lkrVersion = process.env.LKR_VERSION || "0.0.74";
const pyodideCdnBase =
  process.env.PYODIDE_CDN_BASE ||
  `https://cdn.lkr.dev/examples/pyodide/${pyodideVersion}`;

module.exports = {
  entry: path.resolve(__dirname, "src/index.tsx"),
  output: {
    filename: "bundle.js",
    path: path.resolve(__dirname, "dist"),
  },
  performance: {
    hints: false,
  },
  resolve: {
    extensions: [".tsx", ".ts", ".js"],
  },
  module: {
    rules: [
      {
        test: /(\.py|iframeBridge\.js)$/,
        type: "asset/source",
      },
      {
        test: /\.(ts|tsx|js)$/,
        exclude: [/node_modules/, /iframeBridge\.js$/],
        use: {
          loader: "babel-loader",
          options: {
            presets: [
              ["@babel/preset-env", { targets: "defaults" }],
              ["@babel/preset-react", { runtime: "automatic" }],
              "@babel/preset-typescript",
            ],
          },
        },
      },
    ],
  },
  plugins: [
    new webpack.DefinePlugin({
      __PYODIDE_CDN_BASE__: JSON.stringify(pyodideCdnBase),
      __LKR_VERSION__: JSON.stringify(lkrVersion),
    }),
  ],
  devServer: {
    port: 8080,
    allowedHosts: "all",
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "*",
      "Access-Control-Allow-Headers": "*",
    },
  },
};
