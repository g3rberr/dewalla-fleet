import 'package:dewalla_truck/dewalla_truck.dart';
import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

Widget scene({
  bool reduce = false,
  double width = 192,
  DewallaModel model = DewallaModel.truck,
  Brightness brightness = Brightness.light,
  bool muted = false,
}) {
  return MediaQuery(
    data: MediaQueryData(disableAnimations: reduce),
    child: Center(
      child: DewallaTruck(
        width: width,
        model: model,
        brightness: brightness,
        muted: muted,
      ),
    ),
  );
}

void main() {
  final paintFinder = find.descendant(
    of: find.byType(DewallaTruck),
    matching: find.byType(CustomPaint),
  );
  CustomPainter paintOf(WidgetTester tester) =>
      tester.widget<CustomPaint>(paintFinder).painter!;
  Offset offsetOf(WidgetTester tester) => MatrixUtils.transformPoint(
    tester.widget<Transform>(find.byType(Transform)).transform,
    Offset.zero,
  );

  test('GPS model names handle dotted, dotless and combining I', () {
    for (final name in [
      'MERCEDES SPRİNTER',
      'Mercedes-Benz Sprinter',
      '  mercedes   benz  sprınter ',
      'Mercedes Spri\u0307nter',
    ]) {
      expect(DewallaModel.fromName(name), DewallaModel.sprinter);
    }
    for (final name in ['FORD TRANSİT', 'Ford Transit', 'ford transıt']) {
      expect(DewallaModel.fromName(name), DewallaModel.transit);
    }
    for (final name in [null, '', 'FORD', 'TRANSIT', 'Unlisted']) {
      expect(DewallaModel.fromName(name), DewallaModel.truck);
    }
    expect(const DewallaTruck().model, DewallaModel.truck);
  });

  testWidgets('Switching body repaints without replaying entry', (tester) async {
    await tester.pumpWidget(scene());
    await tester.pump(const Duration(seconds: 2));
    var previous = paintOf(tester);
    for (final model in [DewallaModel.sprinter, DewallaModel.transit]) {
      await tester.pumpWidget(scene(model: model));
      final current = paintOf(tester);
      expect(current.shouldRepaint(previous), isTrue);
      expect(offsetOf(tester).distance, closeTo(0, .001));
      await tester.pumpWidget(scene(model: model));
      expect(paintOf(tester).shouldRepaint(current), isFalse);
      expect(tester.binding.transientCallbackCount, 0);
      expect(tester.takeException(), isNull);
      previous = current;
    }
  });

  for (final model in [DewallaModel.sprinter, DewallaModel.transit]) {
    testWidgets('${model.name} themes and sizes', (tester) async {
      for (final width in [44.0, 58.0, 89.0, 90.0, 112.0, 224.0]) {
        for (final brightness in Brightness.values) {
          for (final muted in [false, true]) {
            await tester.pumpWidget(scene(
              model: model,
              width: width,
              brightness: brightness,
              muted: muted,
              reduce: true,
            ));
            expect(tester.getSize(paintFinder), Size(width, width / 2));
            expect(offsetOf(tester), Offset.zero);
            expect(tester.takeException(), isNull);
          }
        }
      }
    });
  }

  testWidgets('Entry ends at 800 ms, float at 1800 ms', (tester) async {
    await tester.pumpWidget(scene());
    expect(tester.getSize(paintFinder), const Size(192, 96));
    expect(offsetOf(tester).dx, -30);
    expect(tester.widget<Opacity>(find.byType(Opacity)).opacity, 0);
    await tester.pump(const Duration(milliseconds: 450));
    expect(offsetOf(tester).dy, closeTo(6, .001));
    await tester.pump(const Duration(milliseconds: 350));
    expect(offsetOf(tester).dx, 0);
    expect(tester.widget<Opacity>(find.byType(Opacity)).opacity, 1);
    await tester.pump(const Duration(milliseconds: 550));
    expect(offsetOf(tester).dy, closeTo(-6, .001));
    await tester.pump(const Duration(milliseconds: 450));
    expect(offsetOf(tester).dy, closeTo(0, .001));
    // Flutter may finish the animation on the tick *after* its end time.
    await tester.pump(const Duration(milliseconds: 16));
    expect(tester.binding.transientCallbackCount, 0);
    await tester.pumpWidget(scene(width: 256));
    await tester.pump(const Duration(seconds: 2));
    expect(offsetOf(tester).dy, closeTo(0, .001));
    expect(tester.binding.transientCallbackCount, 0);
  });

  testWidgets('Reduced motion cancels entry and tilt', (tester) async {
    await tester.pumpWidget(scene());
    await tester.pump(const Duration(milliseconds: 128));
    await tester.pumpWidget(scene(reduce: true, width: 256));
    expect(tester.getSize(paintFinder), const Size(256, 128));
    expect(offsetOf(tester), Offset.zero);
    expect(tester.widget<Opacity>(find.byType(Opacity)).opacity, 1);
    await tester.pump(const Duration(seconds: 1));
    expect(offsetOf(tester), Offset.zero);
  });

  for (final model in DewallaModel.values) {
    testWidgets('${model.name} tilt after settling', (tester) async {
      await tester.pumpWidget(scene(model: model));
      await tester.pump(const Duration(seconds: 2));
      final initial = paintOf(tester);
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: Offset.zero);
      await mouse.moveTo(tester.getCenter(paintFinder) + const Offset(70, 5));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 320));
      expect(paintOf(tester).shouldRepaint(initial), isTrue);
      await mouse.moveTo(Offset.zero);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 320));
      expect(paintOf(tester).shouldRepaint(initial), isFalse);
      expect(tester.binding.transientCallbackCount, 0);
      await mouse.removePointer();
    });
  }
}
