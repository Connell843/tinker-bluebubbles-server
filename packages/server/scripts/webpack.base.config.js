const path = require("path");
const webpack = require("webpack");

module.exports = {
    mode: "development",
    output: {
        path: path.resolve(__dirname, "../dist"),
        filename: "[name].js"
    },
    node: {
        __dirname: false,
        __filename: false
    },
    resolve: {
        extensions: [".tsx", ".ts", ".js", ".json"],
        alias: {
            "@server": path.resolve(__dirname, "../src/server"),
            "@windows": path.resolve(__dirname, "../src/windows"),
            "@trays": path.resolve(__dirname, "../src/trays")
        }
    },
    devtool: "source-map",
    plugins: [
        // Which edition this build is (src/server/edition.ts). BB_EDITION=beta builds the beta, anything else stable
        new webpack.DefinePlugin({
            __BB_EDITION__: JSON.stringify(process.env.BB_EDITION === "beta" ? "beta" : "stable")
        })
    ]
};
